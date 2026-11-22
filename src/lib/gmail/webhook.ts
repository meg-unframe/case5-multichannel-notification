import { emptyResponse, jsonResponse, methodNotAllowed, parseJson, readRawBody } from "../http.js";
import { errorName, type Logger } from "../log.js";
import { parsePushBody, type GmailNotification } from "./pubsub.js";
import { describeSyncError, type GmailSyncResult } from "./sync.js";

export type GmailWebhookDeps = {
  /** Authorization ヘッダーの JWT を検証する */
  readonly authenticate: (authorization: string | null) => Promise<boolean>;
  /** 差分の取り込み */
  readonly sync: (notification: GmailNotification) => Promise<GmailSyncResult>;
  /** 応答を返した後に処理を続ける（本番では @vercel/functions の waitUntil） */
  readonly runInBackground: (task: Promise<unknown>) => void;
  readonly logger: Logger;
  /** 新しく登録された問い合わせがあれば呼ぶ（その場で分類・通知する）。取り込みと同じ応答後の処理の中で待つ */
  readonly onEnqueued?: (inquiryIds: readonly string[]) => void | Promise<unknown>;
};

/**
 * Gmail（Cloud Pub/Sub の push）の Webhook を処理する。
 *
 * - JWT が無効なら 401
 * - 認証済みだが中身が読めない通知は 204 で受け取り済みにする（Pub/Sub が延々と再送しないように）
 * - 取り込みは応答を返した後に行う（Pub/Sub の応答期限内に返すため）。
 *   失敗しても毎分の取りこぼし確認（フェーズ6）で拾い直す
 */
export async function handleGmailWebhook(request: Request, deps: GmailWebhookDeps): Promise<Response> {
  if (request.method !== "POST") {
    return methodNotAllowed("POST");
  }

  const raw = await readRawBody(request);
  if (!raw.ok) return raw.response;

  if (!(await deps.authenticate(request.headers.get("authorization")))) {
    deps.logger("warn", "gmail_webhook_unauthorized");
    return jsonResponse(401, { ok: false, error: "unauthorized" });
  }

  const notification = parsePushBody(parseJson(raw.text));
  if (!notification) {
    deps.logger("warn", "gmail_webhook_invalid_payload");
    return emptyResponse(204);
  }

  deps.logger("info", "gmail_webhook_received", {
    historyId: notification.historyId,
    pubsubMessageId: notification.pubsubMessageId,
  });

  deps.runInBackground(
    deps.sync(notification).then(
      async (result) => {
        if (result.insertedIds.length === 0 || !deps.onEnqueued) return;
        try {
          await deps.onEnqueued(result.insertedIds);
        } catch (error) {
          // その場の処理に失敗しても、毎分の tick が拾い直す
          deps.logger("error", "gmail_webhook_process_failed", { error: errorName(error) });
        }
      },
      (error: unknown) => {
        deps.logger("error", "gmail_webhook_sync_failed", { ...describeSyncError(error), historyId: notification.historyId });
      },
    ),
  );

  return emptyResponse(204);
}
