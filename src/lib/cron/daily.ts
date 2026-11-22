import { verifyBearer } from "../auth.js";
import { describeSyncError } from "../gmail/sync.js";
import { jsonResponse, methodNotAllowed } from "../http.js";
import type { Logger } from "../log.js";

/**
 * 1日1回の daily（Vercel Cron → GET /api/cron/daily）。
 * Vercel は環境変数 CRON_SECRET の値を Authorization: Bearer <CRON_SECRET> として送ってくる。
 * Gmail の watch（7日で切れる）を更新する。Vercel Cron は失敗しても再実行しないが、
 * watch は7日間有効なので、翌日以降の実行で回復できる。
 */

export type DailyDeps = {
  readonly secret: string;
  readonly renewWatch: () => Promise<{ readonly expiration: Date }>;
  readonly logger: Logger;
};

export async function handleDaily(request: Request, deps: DailyDeps): Promise<Response> {
  if (request.method !== "GET") return methodNotAllowed("GET");
  if (!verifyBearer(request.headers.get("authorization"), deps.secret)) {
    deps.logger("warn", "daily_unauthorized");
    return jsonResponse(401, { ok: false, error: "unauthorized" });
  }
  try {
    const { expiration } = await deps.renewWatch();
    return jsonResponse(200, { ok: true, gmailWatchExpiration: expiration.toISOString() });
  } catch (error) {
    deps.logger("error", "daily_gmail_watch_failed", describeSyncError(error));
    return jsonResponse(500, { ok: false, error: "gmail_watch_failed" });
  }
}
