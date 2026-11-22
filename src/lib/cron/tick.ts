import { verifyBearer } from "../auth.js";
import { describeSyncError, syncGmailHistory, type GmailSyncDeps } from "../gmail/sync.js";
import type { GmailWatchStore } from "../gmail/state.js";
import { jsonResponse, methodNotAllowed } from "../http.js";
import { errorName, type Logger } from "../log.js";
import type { WorkerSummary } from "../pipeline/worker.js";

/**
 * 毎分の tick（Supabase の pg_cron → pg_net → POST /api/cron/tick）。
 *
 * Authorization: Bearer <CRON_TICK_SECRET> を照合したら、すぐに 202 を返し（pg_net のタイムアウトは5秒）、
 * 続きを応答の後に行う:
 *   1. Gmail の取りこぼし確認（Pub/Sub の通知が遅れた・届かなかった分を拾う）
 *   2. キューの処理（未処理・失敗・ロック期限切れ・3分を過ぎたクレームを確保して分類・通知）
 *   3. 受信から3分を過ぎても未通知のもの・dead を警告用チャンネルへ
 * 1つの手順が失敗しても、ほかの手順は続ける。
 */

export type TickDeps = {
  readonly secret: string;
  readonly runInBackground: (task: Promise<unknown>) => void;
  /** Gmail の変数が設定されていなければ undefined（その手順だけ飛ばす） */
  readonly syncGmail?: (() => Promise<unknown>) | undefined;
  readonly runWorker: () => Promise<WorkerSummary>;
  readonly alertOverdue: () => Promise<unknown>;
  readonly logger: Logger;
};

export async function runTick(deps: Omit<TickDeps, "secret" | "runInBackground">): Promise<void> {
  const started = Date.now();
  if (deps.syncGmail) {
    try {
      await deps.syncGmail();
    } catch (error) {
      deps.logger("error", "tick_gmail_sync_failed", { error: errorName(error) });
    }
  }
  try {
    await deps.runWorker();
  } catch (error) {
    deps.logger("error", "tick_worker_failed", { error: errorName(error) });
  }
  try {
    await deps.alertOverdue();
  } catch (error) {
    deps.logger("error", "tick_overdue_failed", { error: errorName(error) });
  }
  deps.logger("info", "tick_done", { elapsedMs: Date.now() - started, gmailSync: Boolean(deps.syncGmail) });
}

export function handleTick(request: Request, deps: TickDeps): Promise<Response> {
  if (request.method !== "POST") return Promise.resolve(methodNotAllowed("POST"));
  if (!verifyBearer(request.headers.get("authorization"), deps.secret)) {
    deps.logger("warn", "tick_unauthorized");
    return Promise.resolve(jsonResponse(401, { ok: false, error: "unauthorized" }));
  }
  deps.runInBackground(runTick(deps));
  return Promise.resolve(jsonResponse(202, { ok: true }));
}

/** 記録されているすべての Gmail アカウントについて、前回の位置から差分を取り込む */
export async function syncAllGmail(deps: GmailSyncDeps & { readonly watchStore: Pick<GmailWatchStore, "listEmailAddresses"> }): Promise<number> {
  const addresses = await deps.watchStore.listEmailAddresses();
  let inserted = 0;
  for (const emailAddress of addresses) {
    try {
      inserted += (await syncGmailHistory({ emailAddress }, deps)).inserted;
    } catch (error) {
      deps.logger("error", "tick_gmail_sync_account_failed", describeSyncError(error));
    }
  }
  return inserted;
}
