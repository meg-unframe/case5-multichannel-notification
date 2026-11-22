import type { Logger } from "../log.js";
import type { GmailApi } from "./api.js";
import type { GmailWatchStore } from "./state.js";

/**
 * Gmail の watch（受信トレイの変更を Pub/Sub へ通知する登録）を更新する。
 * 有効期限は7日で、Google は1日1回の呼び出しを推奨しているため、daily の Cron から呼ぶ。
 * 初回の登録では、返ってきた historyId が取り込みの基準位置になる（それ以前のメールは取り込まない）。
 */
export async function renewGmailWatch(
  deps: { readonly api: Pick<GmailApi, "getProfile" | "watch">; readonly store: GmailWatchStore; readonly logger: Logger },
  topicName: string,
): Promise<{ readonly emailAddress: string; readonly historyId: string; readonly expiration: Date }> {
  const profile = await deps.api.getProfile();
  const watch = await deps.api.watch(topicName);
  await deps.store.recordWatch(profile.emailAddress, watch.historyId, watch.expiration);
  deps.logger("info", "gmail_watch_renewed", { historyId: watch.historyId, expiration: watch.expiration.toISOString() });
  return { emailAddress: profile.emailAddress, historyId: watch.historyId, expiration: watch.expiration };
}
