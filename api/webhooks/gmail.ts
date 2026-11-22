/**
 * Gmail の Webhook（POST /api/webhooks/gmail）。
 * Cloud Pub/Sub の push 通知を受け取り、JWT を検証してから、Gmail の差分をキューに登録する。
 */
import { waitUntil } from "@vercel/functions";
import { OAuth2Client } from "google-auth-library";
import { createServerSupabase } from "../../src/lib/db/supabase.js";
import { EnvError, gmailWebhookEnvSchema, parseEnvWith, type GmailWebhookEnv } from "../../src/lib/env.js";
import { createGmailApi, createOAuthAccessTokenProvider } from "../../src/lib/gmail/api.js";
import { authenticatePushRequest, createIdTokenVerifier } from "../../src/lib/gmail/pubsub.js";
import { createSupabaseGmailState } from "../../src/lib/gmail/state.js";
import { syncGmailHistory } from "../../src/lib/gmail/sync.js";
import { handleGmailWebhook } from "../../src/lib/gmail/webhook.js";
import { jsonResponse, methodNotAllowed } from "../../src/lib/http.js";
import { consoleLogger, errorName } from "../../src/lib/log.js";
import { createImmediateProcessor } from "../../src/lib/pipeline/immediate.js";
import { createSupabaseEnqueue } from "../../src/lib/queue/enqueue.js";

// Google の公開鍵はクライアントがキャッシュするため、関数インスタンスの間で使い回す
const certsClient = new OAuth2Client();

function loadEnv(): GmailWebhookEnv | null {
  try {
    return parseEnvWith(gmailWebhookEnvSchema, process.env);
  } catch (error) {
    consoleLogger("error", "gmail_webhook_env_error", {
      error: error instanceof EnvError ? error.message : errorName(error),
    });
    return null;
  }
}

export async function POST(request: Request): Promise<Response> {
  const env = loadEnv();
  if (!env) return jsonResponse(500, { ok: false, error: "server_misconfigured" });

  const verify = createIdTokenVerifier({ client: certsClient, audience: env.GMAIL_PUBSUB_AUDIENCE });
  const db = createServerSupabase(env);
  const syncDeps = {
    api: createGmailApi({ getAccessToken: createOAuthAccessTokenProvider(env) }),
    state: createSupabaseGmailState(db),
    enqueue: createSupabaseEnqueue(db),
    logger: consoleLogger,
  };

  const processNow = createImmediateProcessor(process.env, consoleLogger, db);
  return handleGmailWebhook(request, {
    authenticate: (authorization) =>
      authenticatePushRequest(authorization, { verify, serviceAccountEmail: env.GMAIL_PUBSUB_SERVICE_ACCOUNT }),
    sync: (notification) =>
      syncGmailHistory({ emailAddress: notification.emailAddress, notifiedHistoryId: notification.historyId }, syncDeps),
    runInBackground: waitUntil,
    logger: consoleLogger,
    // 取り込みで新しく登録されたら、同じ応答後の処理の中で分類・通知する
    ...(processNow ? { onEnqueued: () => processNow() } : {}),
  });
}

export function GET(): Response {
  return methodNotAllowed("POST");
}
