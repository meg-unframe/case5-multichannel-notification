/**
 * 毎分の tick（POST /api/cron/tick）。Supabase の pg_cron から pg_net で呼ばれる。
 * Authorization: Bearer <CRON_TICK_SECRET> を照合し、すぐに 202 を返してから処理を続ける。
 */
import { waitUntil } from "@vercel/functions";
import { handleTick, syncAllGmail } from "../../src/lib/cron/tick.js";
import { createServerSupabase } from "../../src/lib/db/supabase.js";
import { EnvError, gmailApiEnvSchema, parseEnvWith, tickEnvSchema, type TickEnv } from "../../src/lib/env.js";
import { createGmailApi, createOAuthAccessTokenProvider } from "../../src/lib/gmail/api.js";
import { createSupabaseGmailState } from "../../src/lib/gmail/state.js";
import { jsonResponse, methodNotAllowed } from "../../src/lib/http.js";
import { consoleLogger, errorName } from "../../src/lib/log.js";
import { createWorkerDeps } from "../../src/lib/pipeline/factory.js";
import { alertOverdue, runWorker } from "../../src/lib/pipeline/worker.js";
import { createSupabaseEnqueue } from "../../src/lib/queue/enqueue.js";

function loadEnv(): TickEnv | null {
  try {
    return parseEnvWith(tickEnvSchema, process.env);
  } catch (error) {
    consoleLogger("error", "tick_env_error", { error: error instanceof EnvError ? error.message : errorName(error) });
    return null;
  }
}

export function POST(request: Request): Promise<Response> {
  const env = loadEnv();
  if (!env) return Promise.resolve(jsonResponse(500, { ok: false, error: "server_misconfigured" }));

  const db = createServerSupabase(env);
  const workerDeps = createWorkerDeps(env, consoleLogger, db);

  // Gmail の変数がそろっていなければ、取りこぼし確認だけ飛ばす
  let syncGmail: (() => Promise<unknown>) | undefined;
  const gmail = gmailApiEnvSchema.safeParse(process.env);
  if (gmail.success) {
    const state = createSupabaseGmailState(db);
    const syncDeps = {
      api: createGmailApi({ getAccessToken: createOAuthAccessTokenProvider(gmail.data) }),
      state,
      watchStore: state,
      enqueue: createSupabaseEnqueue(db),
      logger: consoleLogger,
    };
    syncGmail = () => syncAllGmail(syncDeps);
  }

  return handleTick(request, {
    secret: env.CRON_TICK_SECRET,
    runInBackground: waitUntil,
    syncGmail,
    runWorker: () => runWorker({}, workerDeps),
    alertOverdue: () => alertOverdue(workerDeps),
    logger: consoleLogger,
  });
}

export function GET(): Response {
  return methodNotAllowed("POST");
}
