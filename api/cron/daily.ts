/**
 * 1日1回の daily（GET /api/cron/daily）。Vercel Cron から呼ばれる（vercel.json の crons）。
 * Authorization: Bearer <CRON_SECRET> を照合し、Gmail の watch を更新する。
 */
import { handleDaily } from "../../src/lib/cron/daily.js";
import { createServerSupabase } from "../../src/lib/db/supabase.js";
import { dailyEnvSchema, EnvError, parseEnvWith, type DailyEnv } from "../../src/lib/env.js";
import { createGmailApi, createOAuthAccessTokenProvider } from "../../src/lib/gmail/api.js";
import { createSupabaseGmailState } from "../../src/lib/gmail/state.js";
import { renewGmailWatch } from "../../src/lib/gmail/watch.js";
import { jsonResponse } from "../../src/lib/http.js";
import { consoleLogger, errorName } from "../../src/lib/log.js";

function loadEnv(): DailyEnv | null {
  try {
    return parseEnvWith(dailyEnvSchema, process.env);
  } catch (error) {
    consoleLogger("error", "daily_env_error", { error: error instanceof EnvError ? error.message : errorName(error) });
    return null;
  }
}

export async function GET(request: Request): Promise<Response> {
  const env = loadEnv();
  if (!env) return jsonResponse(500, { ok: false, error: "server_misconfigured" });

  const deps = {
    api: createGmailApi({ getAccessToken: createOAuthAccessTokenProvider(env) }),
    store: createSupabaseGmailState(createServerSupabase(env)),
    logger: consoleLogger,
  };
  return handleDaily(request, {
    secret: env.CRON_SECRET,
    renewWatch: () => renewGmailWatch(deps, env.GMAIL_PUBSUB_TOPIC),
    logger: consoleLogger,
  });
}
