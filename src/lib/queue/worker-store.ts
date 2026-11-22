import { isCategory, type Category } from "../classify/categories.js";
import { dbErrorCode, type DbClient } from "../db/supabase.js";
import type { InquirySource } from "./enqueue.js";

/**
 * キューの処理に使うデータベース操作（claim_jobs / record_classification / mark_notified / mark_failed / overdue_unnotified）。
 */

export type InquiryStatus = "pending" | "processing" | "classified" | "notified" | "failed" | "dead";

export type QueuedInquiry = {
  readonly id: string;
  readonly source: InquirySource;
  readonly subject: string | null;
  readonly body: string;
  readonly sender: string | null;
  readonly receivedAt: Date;
  readonly status: InquiryStatus;
  readonly category: Category | null;
  readonly confidence: number | null;
  readonly reason: string | null;
  readonly attempts: number;
  readonly lastError: string | null;
};

/** claim_jobs で確保したもの（結果の書き込みに lock_token が必要） */
export type ClaimedInquiry = QueuedInquiry & { readonly lockToken: string };

export type QueueStore = {
  claimJobs(options: { limit: number; lockSeconds: number; complaintOverdueSeconds: number }): Promise<ClaimedInquiry[]>;
  recordClassification(id: string, lockToken: string, result: { category: Category; confidence: number; reason: string }): Promise<boolean>;
  markNotified(id: string, lockToken: string): Promise<boolean>;
  /** 更新後の状態（failed / dead）。lock_token が一致しなければ null */
  markFailed(id: string, lockToken: string, error: string, maxAttempts?: number): Promise<"failed" | "dead" | null>;
  overdueUnnotified(minutes: number): Promise<QueuedInquiry[]>;
};

export class QueueStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueueStoreError";
  }
}

type InquiryRow = {
  id: string;
  source: string;
  subject: string | null;
  body: string;
  sender: string | null;
  received_at: string;
  status: string;
  category: string | null;
  confidence: number | null;
  reason: string | null;
  attempts: number;
  last_error: string | null;
  lock_token: string | null;
};

const STATUSES: readonly string[] = ["pending", "processing", "classified", "notified", "failed", "dead"];

export function toQueuedInquiry(row: InquiryRow): QueuedInquiry {
  if (row.source !== "gmail" && row.source !== "line") throw new QueueStoreError("source が想定と違います");
  if (!STATUSES.includes(row.status)) throw new QueueStoreError("status が想定と違います");
  return {
    id: row.id,
    source: row.source,
    subject: row.subject,
    body: row.body,
    sender: row.sender,
    receivedAt: new Date(row.received_at),
    status: row.status as InquiryStatus,
    category: isCategory(row.category) ? row.category : null,
    confidence: row.confidence,
    reason: row.reason,
    attempts: row.attempts,
    lastError: row.last_error,
  };
}

function toClaimed(row: InquiryRow): ClaimedInquiry {
  if (!row.lock_token) throw new QueueStoreError("確保した問い合わせに lock_token がありません");
  return { ...toQueuedInquiry(row), lockToken: row.lock_token };
}

function fail(fn: string, error: { code?: string } | null): never {
  throw new QueueStoreError(`${fn} に失敗しました（code: ${dbErrorCode(error)}）`);
}

export function createSupabaseQueueStore(db: Pick<DbClient, "rpc">): QueueStore {
  return {
    async claimJobs({ limit, lockSeconds, complaintOverdueSeconds }) {
      const { data, error } = await db.rpc("claim_jobs", {
        p_limit: limit,
        p_lock_seconds: lockSeconds,
        p_complaint_overdue_seconds: complaintOverdueSeconds,
      });
      if (error) fail("claim_jobs", error);
      return (data ?? []).map(toClaimed);
    },

    async recordClassification(id, lockToken, result) {
      const { data, error } = await db.rpc("record_classification", {
        p_id: id,
        p_lock_token: lockToken,
        p_category: result.category,
        p_confidence: result.confidence,
        p_reason: result.reason,
      });
      if (error) fail("record_classification", error);
      return data === true;
    },

    async markNotified(id, lockToken) {
      const { data, error } = await db.rpc("mark_notified", { p_id: id, p_lock_token: lockToken });
      if (error) fail("mark_notified", error);
      return data === true;
    },

    async markFailed(id, lockToken, errorText, maxAttempts) {
      const args = { p_id: id, p_lock_token: lockToken, p_error: errorText, ...(maxAttempts === undefined ? {} : { p_max_attempts: maxAttempts }) };
      const { data, error } = await db.rpc("mark_failed", args);
      if (error) fail("mark_failed", error);
      return data === "failed" || data === "dead" ? data : null;
    },

    async overdueUnnotified(minutes) {
      const { data, error } = await db.rpc("overdue_unnotified", { p_minutes: minutes });
      if (error) fail("overdue_unnotified", error);
      return (data ?? []).map(toQueuedInquiry);
    },
  };
}
