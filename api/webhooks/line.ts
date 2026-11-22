/**
 * LINE 公式アカウントの Webhook（POST /api/webhooks/line）。
 * 署名を検証し、テキストメッセージを Supabase のキューに登録する。
 * 新しく登録されたら、応答を返した後にその場で分類・通知する（失敗しても毎分の tick が拾い直す）。
 */
import { waitUntil } from "@vercel/functions";
import { createServerSupabase } from "../../src/lib/db/supabase.js";
import { createImmediateProcessor } from "../../src/lib/pipeline/immediate.js";
import { EnvError, lineWebhookEnvSchema, parseEnvWith } from "../../src/lib/env.js";
import { jsonResponse, methodNotAllowed } from "../../src/lib/http.js";
import { handleLineWebhook } from "../../src/lib/line/webhook.js";
import { consoleLogger, errorName } from "../../src/lib/log.js";
import { createSupabaseEnqueue } from "../../src/lib/queue/enqueue.js";

export async function POST(request: Request): Promise<Response> {
  let env;
  try {
    env = parseEnvWith(lineWebhookEnvSchema, process.env);
  } catch (error) {
    // 変数名だけを記録する（EnvError のメッセージに値は含まれない）
    consoleLogger("error", "line_webhook_env_error", {
      error: error instanceof EnvError ? error.message : errorName(error),
    });
    return jsonResponse(500, { ok: false, error: "server_misconfigured" });
  }

  const db = createServerSupabase(env);
  const processNow = createImmediateProcessor(process.env, consoleLogger, db);
  return handleLineWebhook(request, {
    channelSecret: env.LINE_CHANNEL_SECRET,
    enqueue: createSupabaseEnqueue(db),
    logger: consoleLogger,
    // 応答を返した後に、その場で分類・通知する（クレームを5分以内に届けるため）
    ...(processNow ? { onEnqueued: () => waitUntil(processNow()) } : {}),
  });
}

export function GET(): Response {
  return methodNotAllowed("POST");
}
