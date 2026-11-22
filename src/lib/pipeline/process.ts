import { REVIEW_CONFIDENCE_THRESHOLD } from "../classify/categories.js";
import type { ClassificationResult } from "../classify/classify.js";
import type { InquiryForPrompt } from "../classify/prompt.js";
import { errorName, type Logger } from "../log.js";
import type { AlertOutcome } from "../notify/alert.js";
import type { DispatchResult } from "../notify/dispatch.js";
import type { AlertDetails } from "../notify/format.js";
import type { NotifyClassification, NotifyInquiry } from "../notify/types.js";
import type { ClaimedInquiry, QueueStore } from "../queue/worker-store.js";

/**
 * 確保した問い合わせ1件を処理する: 分類 → 結果の記録 → 通知 → mark_notified / mark_failed。
 *
 * - すでに分類済み（前回、通知の途中で失敗した）なら分類し直さず、記録済みの結果で通知する
 * - 分類の失敗
 *   - refusal（応答の拒否）・permanent（400・401 など）: 再試行しても変わらないため、すぐ警告を送って dead にする
 *   - retryable・truncated・invalid_output: mark_failed（1分 → 2分 → 4分の間隔で再試行、5回で dead）
 * - 通知の失敗: mark_failed（設定の誤りは直れば成功するため、上限まで再試行する）
 * - dead になったら警告を送る（1件につき1回）
 * - lock_token が一致しない（ロック期限切れで別の処理が取り直した）場合は何もしない
 */

export const DEFAULT_MAX_ATTEMPTS = 5;

export type ProcessDeps = {
  readonly queue: QueueStore;
  readonly classify: (input: InquiryForPrompt) => Promise<ClassificationResult>;
  readonly notify: (inquiry: NotifyInquiry, classification: NotifyClassification) => Promise<DispatchResult>;
  readonly alert: (inquiry: NotifyInquiry, details: AlertDetails) => Promise<AlertOutcome>;
  readonly logger: Logger;
  readonly now?: () => Date;
  readonly maxAttempts?: number;
};

export type ProcessStatus = "notified" | "failed" | "dead" | "lost_lock";

export type ProcessOutcome = {
  readonly inquiryId: string;
  readonly status: ProcessStatus;
  readonly category: NotifyClassification["category"] | null;
  /** 受信から通知完了までの秒数（notified のときだけ） */
  readonly latencySeconds?: number;
};

function toNotifyInquiry(job: ClaimedInquiry): NotifyInquiry {
  return { id: job.id, source: job.source, subject: job.subject, body: job.body, sender: job.sender, receivedAt: job.receivedAt };
}

export async function processClaimedInquiry(job: ClaimedInquiry, deps: ProcessDeps): Promise<ProcessOutcome> {
  const now = deps.now ?? (() => new Date());
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const inquiry = toNotifyInquiry(job);
  let category = job.category;

  const failAndMaybeAlert = async (error: string, options: { immediateDead?: boolean; alertKind?: AlertDetails["kind"] } = {}): Promise<ProcessOutcome> => {
    const status = await deps.queue.markFailed(job.id, job.lockToken, error, options.immediateDead ? 1 : maxAttempts);
    if (status === null) return { inquiryId: job.id, status: "lost_lock", category };
    if (status === "dead") {
      await deps.alert(inquiry, {
        kind: options.alertKind ?? "dead",
        category,
        attempts: job.attempts,
        lastError: error,
        now: now(),
      });
    }
    deps.logger(status === "dead" ? "error" : "warn", "inquiry_failed", { inquiryId: job.id, status, error, attempts: job.attempts });
    return { inquiryId: job.id, status, category };
  };

  try {
    // 1. 分類（未分類のときだけ）
    let classification: NotifyClassification;
    if (job.category === null || job.confidence === null || job.reason === null) {
      const result = await deps.classify({ source: job.source, subject: job.subject, body: job.body });
      if (!result.ok) {
        const unrecoverable = result.kind === "refusal" || result.kind === "permanent";
        return await failAndMaybeAlert(`classify:${result.kind}${result.status ? `:${result.status}` : ""}`, {
          immediateDead: unrecoverable,
          alertKind: unrecoverable ? "unclassifiable" : "dead",
        });
      }
      if (!(await deps.queue.recordClassification(job.id, job.lockToken, result))) {
        return { inquiryId: job.id, status: "lost_lock", category: null };
      }
      category = result.category;
      classification = { category: result.category, confidence: result.confidence, reason: result.reason, needsReview: result.needsReview };
      deps.logger("info", "inquiry_classified", { inquiryId: job.id, category: result.category, confidence: result.confidence, model: result.model });
    } else {
      classification = {
        category: job.category,
        confidence: job.confidence,
        reason: job.reason,
        needsReview: job.confidence < REVIEW_CONFIDENCE_THRESHOLD,
      };
    }

    // 2. 通知
    const dispatched = await deps.notify(inquiry, classification);
    if (!dispatched.allSent) {
      const errors = dispatched.outcomes.flatMap((o) => (o.status === "failed" ? [`${o.channel}:${o.error}`] : [])).join(",");
      return await failAndMaybeAlert(`notify:${errors}`);
    }

    // 3. 完了
    if (!(await deps.queue.markNotified(job.id, job.lockToken))) {
      return { inquiryId: job.id, status: "lost_lock", category };
    }
    const latencySeconds = Math.round((now().getTime() - job.receivedAt.getTime()) / 1000);
    deps.logger("info", "inquiry_notified", { inquiryId: job.id, category: classification.category, latencySeconds });
    return { inquiryId: job.id, status: "notified", category: classification.category, latencySeconds };
  } catch (error) {
    // データベースの障害など。記録できればキューの再試行に任せる
    deps.logger("error", "inquiry_process_error", { inquiryId: job.id, error: errorName(error) });
    try {
      return await failAndMaybeAlert(`exception:${errorName(error)}`);
    } catch (markError) {
      deps.logger("error", "inquiry_mark_failed_error", { inquiryId: job.id, error: errorName(markError) });
      // 記録もできない場合は、ロック期限切れ後に claim_jobs が取り直す
      return { inquiryId: job.id, status: "failed", category };
    }
  }
}
