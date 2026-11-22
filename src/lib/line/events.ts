import { z } from "zod";
import type { NewInquiry } from "../queue/enqueue.js";

/**
 * LINE Messaging API の Webhook イベントから、登録する問い合わせを取り出す。
 *
 * - 登録するのはテキストメッセージだけ（スタンプ・画像などは登録せず、件数だけ記録する）
 * - mode が standby（別のチャネルが応答中）のイベントは扱わない
 * - 1件の形式がおかしくても、ほかのイベントは処理する
 */

const payloadSchema = z.object({
  destination: z.string().optional(),
  events: z.array(z.unknown()),
});

const eventSchema = z
  .object({
    type: z.string(),
    mode: z.string().optional(),
    timestamp: z.number().int().positive(),
    webhookEventId: z.string().optional(),
    source: z.object({ type: z.string(), userId: z.string().optional() }).loose().optional(),
    message: z.object({ type: z.string(), id: z.string().min(1), text: z.string().optional() }).loose().optional(),
    deliveryContext: z.object({ isRedelivery: z.boolean() }).loose().optional(),
  })
  .loose();

export type SkipReason = "invalid_event" | "standby" | "not_message" | "non_text_message" | "empty_text";

export type ExtractedLineEvents = {
  readonly inquiries: NewInquiry[];
  readonly skipped: Readonly<Record<SkipReason, number>>;
  readonly redeliveries: number;
};

/** payload 全体の形式が想定と違えば null */
export function extractLineInquiries(payload: unknown): ExtractedLineEvents | null {
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) return null;

  const inquiries: NewInquiry[] = [];
  const skipped: Record<SkipReason, number> = {
    invalid_event: 0,
    standby: 0,
    not_message: 0,
    non_text_message: 0,
    empty_text: 0,
  };
  let redeliveries = 0;

  for (const raw of parsed.data.events) {
    const event = eventSchema.safeParse(raw);
    if (!event.success) {
      skipped.invalid_event++;
      continue;
    }
    const e = event.data;
    if (e.deliveryContext?.isRedelivery) redeliveries++;
    if (e.mode === "standby") {
      skipped.standby++;
      continue;
    }
    if (e.type !== "message" || !e.message) {
      skipped.not_message++;
      continue;
    }
    if (e.message.type !== "text") {
      skipped.non_text_message++;
      continue;
    }
    const text = e.message.text ?? "";
    if (text.trim() === "") {
      skipped.empty_text++;
      continue;
    }
    inquiries.push({
      source: "line",
      externalId: e.message.id,
      body: text,
      receivedAt: new Date(e.timestamp),
      sender: e.source?.userId ?? null,
      subject: null,
    });
  }

  return { inquiries, skipped, redeliveries };
}
