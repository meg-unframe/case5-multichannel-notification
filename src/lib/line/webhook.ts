import { jsonResponse, methodNotAllowed, parseJson, readRawBody } from "../http.js";
import { errorName, type Logger } from "../log.js";
import type { EnqueueFn, EnqueueResult } from "../queue/enqueue.js";
import { extractLineInquiries } from "./events.js";
import { verifyLineSignature } from "./signature.js";

export type LineWebhookDeps = {
  readonly channelSecret: string;
  readonly enqueue: EnqueueFn;
  readonly logger: Logger;
  /** 新しく登録された問い合わせがあれば呼ぶ（その場で分類・通知する処理を応答後に始める） */
  readonly onEnqueued?: (inquiryIds: readonly string[]) => void;
};

/**
 * LINE の Webhook を処理する。
 *
 * - 署名が正しくなければ 401（理由は返さない）
 * - 登録に失敗したら 500（LINE の再送が有効なら再送され、重複はデータベースで弾く）
 * - Webhook URL の検証（events が空）には 200
 */
export async function handleLineWebhook(request: Request, deps: LineWebhookDeps): Promise<Response> {
  if (request.method !== "POST") {
    return methodNotAllowed("POST");
  }

  const raw = await readRawBody(request);
  if (!raw.ok) return raw.response;

  if (!verifyLineSignature(raw.bytes, request.headers.get("x-line-signature"), deps.channelSecret)) {
    deps.logger("warn", "line_webhook_invalid_signature");
    return jsonResponse(401, { ok: false, error: "unauthorized" });
  }

  const extracted = extractLineInquiries(parseJson(raw.text));
  if (!extracted) {
    deps.logger("warn", "line_webhook_invalid_payload");
    return jsonResponse(400, { ok: false, error: "invalid_payload" });
  }

  const results: EnqueueResult[] = [];
  try {
    for (const inquiry of extracted.inquiries) {
      results.push(await deps.enqueue(inquiry));
    }
  } catch (error) {
    deps.logger("error", "line_webhook_enqueue_failed", {
      error: errorName(error),
      enqueuedBeforeFailure: results.length,
      total: extracted.inquiries.length,
    });
    return jsonResponse(500, { ok: false, error: "enqueue_failed" });
  }

  const inserted = results.filter((r) => r.inserted).map((r) => r.inquiryId);
  const skippedTotal = Object.values(extracted.skipped).reduce((a, b) => a + b, 0);
  deps.logger("info", "line_webhook_received", {
    inquiries: extracted.inquiries.length,
    inserted: inserted.length,
    duplicates: results.length - inserted.length,
    redeliveries: extracted.redeliveries,
    skipped: skippedTotal,
    skippedNonText: extracted.skipped.non_text_message,
  });

  if (inserted.length > 0) deps.onEnqueued?.(inserted);

  return jsonResponse(200, {
    ok: true,
    inserted: inserted.length,
    duplicates: results.length - inserted.length,
    skipped: skippedTotal,
  });
}
