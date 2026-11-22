import { z } from "zod";

/** Gmail API（users.messages.get / users.history.list）の応答のうち、使う部分だけ */

export type GmailHeader = { readonly name: string; readonly value: string };

export type GmailPart = {
  readonly mimeType?: string | undefined;
  readonly filename?: string | undefined;
  readonly headers?: readonly GmailHeader[] | undefined;
  readonly body?: { readonly data?: string | undefined; readonly size?: number | undefined; readonly attachmentId?: string | undefined } | undefined;
  readonly parts?: readonly GmailPart[] | undefined;
};

const headerSchema = z.object({ name: z.string(), value: z.string() }).loose();

export const gmailPartSchema: z.ZodType<GmailPart> = z.lazy(() =>
  z
    .object({
      mimeType: z.string().optional(),
      filename: z.string().optional(),
      headers: z.array(headerSchema).optional(),
      body: z
        .object({ data: z.string().optional(), size: z.number().optional(), attachmentId: z.string().optional() })
        .loose()
        .optional(),
      parts: z.array(gmailPartSchema).optional(),
    })
    .loose(),
);

export const gmailMessageSchema = z
  .object({
    id: z.string().min(1),
    threadId: z.string().optional(),
    labelIds: z.array(z.string()).optional(),
    internalDate: z.string().regex(/^\d+$/).optional(),
    payload: gmailPartSchema.optional(),
  })
  .loose();

export type GmailMessage = z.infer<typeof gmailMessageSchema>;

export const historyPageSchema = z
  .object({
    history: z
      .array(
        z
          .object({
            id: z.string().regex(/^\d+$/),
            messagesAdded: z
              .array(
                z
                  .object({
                    message: z.object({ id: z.string().min(1), labelIds: z.array(z.string()).optional() }).loose(),
                  })
                  .loose(),
              )
              .optional(),
          })
          .loose(),
      )
      .optional(),
    historyId: z.string().regex(/^\d+$/).optional(),
    nextPageToken: z.string().optional(),
  })
  .loose();

export type HistoryPage = z.infer<typeof historyPageSchema>;

/** 取り込む対象のラベル判定: 受信トレイにあり、送信済み・迷惑メール・下書き・ゴミ箱でないもの */
const EXCLUDED_LABELS = new Set(["SENT", "SPAM", "DRAFT", "TRASH", "CHAT"]);

export function isInboxMessage(labelIds: readonly string[] | undefined): boolean {
  if (!labelIds) return false;
  return labelIds.includes("INBOX") && !labelIds.some((label) => EXCLUDED_LABELS.has(label));
}
