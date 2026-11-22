import { errorName, type Logger } from "../log.js";
import type { EnqueueFn } from "../queue/enqueue.js";
import { GmailApiError, type GmailApi } from "./api.js";
import { extractMail } from "./mime.js";
import type { GmailStateStore } from "./state.js";
import { isInboxMessage } from "./types.js";

/**
 * Gmail の差分を取り込んでキューに登録する。
 * Pub/Sub の通知を受けたとき（Webhook）と、毎分の取りこぼし確認（フェーズ6の tick）の両方で使う。
 *
 * - 前回の位置（gmail_sync_state）から history.list で「メッセージの追加」を取得する
 * - 受信トレイのメッセージだけを messages.get で取得し、登録する（重複はデータベースで弾く）
 * - すべて登録できたら位置を進める。途中で失敗したら位置を進めず例外を投げる（次回やり直す）
 * - 前回の位置がなければ、通知の historyId を基準として記録するだけ（それ以前は取り込まない）
 * - 前回の位置が古すぎて履歴が取れない（404）場合は、位置を通知の historyId に合わせ直す
 */

export const DEFAULT_MAX_MESSAGES = 50;

export type GmailSyncStatus = "baseline" | "up_to_date" | "synced" | "history_reset";

export type GmailSyncResult = {
  readonly status: GmailSyncStatus;
  readonly found: number;
  readonly inserted: number;
  readonly duplicates: number;
  readonly missing: number;
  readonly skippedNotInbox: number;
  readonly insertedIds: readonly string[];
  readonly historyId: string | null;
  /** 上限件数に達したため、残りは次回に回した */
  readonly capped: boolean;
};

export type GmailSyncDeps = {
  readonly api: Pick<GmailApi, "listHistory" | "getMessage">;
  readonly state: GmailStateStore;
  readonly enqueue: EnqueueFn;
  readonly logger: Logger;
  readonly maxMessages?: number;
};

function result(partial: Partial<GmailSyncResult> & Pick<GmailSyncResult, "status" | "historyId">): GmailSyncResult {
  return { found: 0, inserted: 0, duplicates: 0, missing: 0, skippedNotInbox: 0, insertedIds: [], capped: false, ...partial };
}

export async function syncGmailHistory(
  input: { readonly emailAddress: string; readonly notifiedHistoryId?: string | null },
  deps: GmailSyncDeps,
): Promise<GmailSyncResult> {
  const email = input.emailAddress.toLowerCase();
  const notified = input.notifiedHistoryId ?? null;
  const maxMessages = deps.maxMessages ?? DEFAULT_MAX_MESSAGES;

  const last = await deps.state.getLastHistoryId(email);
  if (last === null) {
    if (notified === null) return result({ status: "up_to_date", historyId: null });
    const historyId = await deps.state.advance(email, notified);
    deps.logger("info", "gmail_sync_baseline", { historyId });
    return result({ status: "baseline", historyId });
  }
  if (notified !== null && BigInt(notified) <= BigInt(last)) {
    return result({ status: "up_to_date", historyId: last });
  }

  // 1. 追加されたメッセージの ID を集める
  const ids: string[] = [];
  const seen = new Set<string>();
  let latest = last;
  let capped = false;
  let pageToken: string | undefined;
  try {
    pages: do {
      const page = await deps.api.listHistory(last, pageToken);
      for (const entry of page.history ?? []) {
        const newIds = (entry.messagesAdded ?? [])
          .filter((added) => isInboxMessage(added.message.labelIds) && !seen.has(added.message.id))
          .map((added) => added.message.id);
        if (ids.length + newIds.length > maxMessages && ids.length > 0) {
          capped = true;
          break pages;
        }
        for (const id of newIds) {
          seen.add(id);
          ids.push(id);
        }
        latest = entry.id;
      }
      if (page.historyId && !page.nextPageToken) latest = page.historyId;
      pageToken = page.nextPageToken;
    } while (pageToken);
  } catch (error) {
    if (error instanceof GmailApiError && error.status === 404) {
      const resetTo = notified ?? last;
      const historyId = await deps.state.advance(email, resetTo);
      deps.logger("warn", "gmail_sync_history_reset", { from: last, to: historyId });
      return result({ status: "history_reset", historyId });
    }
    throw error;
  }

  // 2. メッセージを取得して登録する
  let inserted = 0;
  let duplicates = 0;
  let missing = 0;
  let skippedNotInbox = 0;
  const insertedIds: string[] = [];
  for (const id of ids) {
    const message = await deps.api.getMessage(id);
    if (!message) {
      missing++;
      continue;
    }
    if (!isInboxMessage(message.labelIds)) {
      skippedNotInbox++;
      continue;
    }
    const mail = extractMail(message);
    const enqueued = await deps.enqueue({
      source: "gmail",
      externalId: message.id,
      subject: mail.subject,
      sender: mail.fromAddress,
      body: mail.body,
      receivedAt: mail.receivedAt,
    });
    if (enqueued.inserted) {
      inserted++;
      insertedIds.push(enqueued.inquiryId);
    } else {
      duplicates++;
    }
  }

  // 3. 位置を進める（ここまで例外がなかった場合だけ）
  let historyId = latest;
  if (BigInt(latest) > BigInt(last)) {
    historyId = await deps.state.advance(email, latest);
  }

  const summary = result({
    status: "synced",
    found: ids.length,
    inserted,
    duplicates,
    missing,
    skippedNotInbox,
    insertedIds,
    historyId,
    capped,
  });
  deps.logger(capped ? "warn" : "info", "gmail_sync_done", {
    found: summary.found,
    inserted,
    duplicates,
    missing,
    skippedNotInbox,
    capped,
    historyId,
  });
  return summary;
}

/** 例外を記録用の情報に変える（メッセージ本文は含めない） */
export function describeSyncError(error: unknown): { error: string; status?: number } {
  if (error instanceof GmailApiError) return { error: error.name, status: error.status };
  return { error: errorName(error) };
}
