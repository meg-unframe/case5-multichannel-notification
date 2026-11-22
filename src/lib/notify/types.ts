import type { Category } from "../classify/categories.js";
import type { InquirySource } from "../queue/enqueue.js";

/** 通知先（データベースの notifications.channel と同じ値） */
export type NotificationChannel = "slack" | "line_manager" | "slack_review" | "slack_alert";

/** 通知に使う問い合わせの情報 */
export type NotifyInquiry = {
  readonly id: string;
  readonly source: InquirySource;
  readonly subject: string | null;
  readonly body: string;
  readonly sender: string | null;
  readonly receivedAt: Date;
};

/** 通知に使う分類結果 */
export type NotifyClassification = {
  readonly category: Category;
  readonly confidence: number;
  readonly reason: string;
  readonly needsReview: boolean;
};

/**
 * 送信の結果。送信処理は例外を投げず、この形で返す。
 * - retryable: 時間をおけば成功しうる（レート制限・一時的な障害・タイムアウト）
 * - error: 記録用の短いコード（本文や秘密情報は含めない）
 */
export type SendResult =
  | { readonly ok: true; readonly externalRef: string | null }
  | { readonly ok: false; readonly retryable: boolean; readonly error: string; readonly retryAfterSeconds?: number };
