import { dbErrorCode, type DbClient } from "../db/supabase.js";

/** データベースの制約に合わせた上限（文字数） */
export const LIMITS = {
  externalId: 512,
  sender: 512,
  subject: 1000,
  body: 20000,
} as const;

export type InquirySource = "gmail" | "line";

export type NewInquiry = {
  readonly source: InquirySource;
  readonly externalId: string;
  readonly body: string;
  readonly receivedAt: Date;
  readonly sender?: string | null | undefined;
  readonly subject?: string | null | undefined;
};

export type EnqueueResult = { readonly inquiryId: string; readonly inserted: boolean };

/** 問い合わせを登録する。同じ (source, externalId) が登録済みなら inserted = false */
export type EnqueueFn = (inquiry: NewInquiry) => Promise<EnqueueResult>;

export class QueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QueueError";
  }
}

/** 文字数（サロゲートペアを1文字と数える）で切り詰める */
export function truncateChars(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join("");
}

type RpcArgs = {
  p_source: string;
  p_external_id: string;
  p_body: string;
  p_received_at: string;
  p_sender?: string;
  p_subject?: string;
};

/** データベースに渡す値に整える（空の本文は登録できないため、代わりの文言を入れる） */
export function toRpcArgs(inquiry: NewInquiry): RpcArgs {
  const externalId = inquiry.externalId.trim();
  if (externalId === "" || externalId.length > LIMITS.externalId) {
    throw new QueueError("外部IDが空か、長すぎます");
  }
  if (Number.isNaN(inquiry.receivedAt.getTime())) {
    throw new QueueError("受信時刻が不正です");
  }
  const body = inquiry.body.trim() === "" ? "（本文なし）" : truncateChars(inquiry.body, LIMITS.body);
  const args: RpcArgs = {
    p_source: inquiry.source,
    p_external_id: externalId,
    p_body: body,
    p_received_at: inquiry.receivedAt.toISOString(),
  };
  const sender = inquiry.sender?.trim();
  if (sender) args.p_sender = truncateChars(sender, LIMITS.sender);
  const subject = inquiry.subject?.trim();
  if (subject) args.p_subject = truncateChars(subject, LIMITS.subject);
  return args;
}

/** Supabase の RPC（enqueue_inquiry）で登録する */
export function createSupabaseEnqueue(db: Pick<DbClient, "rpc">): EnqueueFn {
  return async (inquiry) => {
    const { data, error } = await db.rpc("enqueue_inquiry", toRpcArgs(inquiry));
    if (error) {
      throw new QueueError(`enqueue_inquiry に失敗しました（code: ${dbErrorCode(error)}）`);
    }
    const row = Array.isArray(data) ? data[0] : undefined;
    if (!row || typeof row.inquiry_id !== "string" || typeof row.inserted !== "boolean") {
      throw new QueueError("enqueue_inquiry の戻り値が想定と違います");
    }
    return { inquiryId: row.inquiry_id, inserted: row.inserted };
  };
}
