import { errorName, type Logger } from "../log.js";
import type { NotifyInquiry } from "../notify/types.js";
import type { AlertDetails } from "../notify/format.js";
import type { AlertOutcome } from "../notify/alert.js";
import type { QueueStore } from "../queue/worker-store.js";
import { processClaimedInquiry, type ProcessDeps, type ProcessOutcome } from "./process.js";

/**
 * キューの処理（tick と、Webhook を受けたその場の処理の両方で使う）。
 *
 * - 同時に処理する件数（concurrency）ずつ claim_jobs で確保し、合計 limit 件まで処理する
 * - 打ち切り時刻（deadline）を過ぎたら新しく確保しない（確保したまま処理しない問い合わせを作らない）
 * - 確保の順番はデータベース側でクレームを優先している
 */

export const WORKER_DEFAULTS = {
  limit: 10,
  concurrency: 3,
  budgetMs: 240_000,
  /** 1件の処理（分類30秒×再試行1回＋通知）に十分な長さ。期限が切れたら別の処理が取り直す */
  lockSeconds: 120,
  complaintOverdueSeconds: 180,
} as const;

export type WorkerOptions = {
  readonly limit?: number;
  readonly concurrency?: number;
  readonly budgetMs?: number;
};

export type WorkerSummary = {
  readonly claimed: number;
  readonly notified: number;
  readonly failed: number;
  readonly dead: number;
  readonly lostLock: number;
  readonly stoppedByDeadline: boolean;
  readonly outcomes: readonly ProcessOutcome[];
};

export type WorkerDeps = ProcessDeps & { readonly clock?: () => number };

export async function runWorker(options: WorkerOptions, deps: WorkerDeps): Promise<WorkerSummary> {
  const limit = options.limit ?? WORKER_DEFAULTS.limit;
  const concurrency = Math.max(1, options.concurrency ?? WORKER_DEFAULTS.concurrency);
  const clock = deps.clock ?? (() => Date.now());
  const deadline = clock() + (options.budgetMs ?? WORKER_DEFAULTS.budgetMs);

  const outcomes: ProcessOutcome[] = [];
  let claimed = 0;
  let stoppedByDeadline = false;

  while (claimed < limit) {
    if (clock() >= deadline) {
      stoppedByDeadline = true;
      break;
    }
    const batch = await deps.queue.claimJobs({
      limit: Math.min(concurrency, limit - claimed),
      lockSeconds: WORKER_DEFAULTS.lockSeconds,
      complaintOverdueSeconds: WORKER_DEFAULTS.complaintOverdueSeconds,
    });
    if (batch.length === 0) break;
    claimed += batch.length;
    outcomes.push(...(await Promise.all(batch.map((job) => processClaimedInquiry(job, deps)))));
  }

  const count = (status: ProcessOutcome["status"]) => outcomes.filter((o) => o.status === status).length;
  const summary: WorkerSummary = {
    claimed,
    notified: count("notified"),
    failed: count("failed"),
    dead: count("dead"),
    lostLock: count("lost_lock"),
    stoppedByDeadline,
    outcomes,
  };
  if (claimed > 0 || stoppedByDeadline) {
    deps.logger("info", "worker_done", {
      claimed,
      notified: summary.notified,
      failed: summary.failed,
      dead: summary.dead,
      lostLock: summary.lostLock,
      stoppedByDeadline,
    });
  }
  return summary;
}

/**
 * 受信から一定時間たっても未通知のもの（クレーム・未分類・dead）を警告用チャンネルへ送る。
 * 警告は1件につき1回（送信済みなら already_sent）。
 */
export async function alertOverdue(
  deps: {
    readonly queue: Pick<QueueStore, "overdueUnnotified">;
    readonly alert: (inquiry: NotifyInquiry, details: AlertDetails) => Promise<AlertOutcome>;
    readonly logger: Logger;
    readonly now?: () => Date;
  },
  options: { readonly minutes?: number; readonly maxAlerts?: number } = {},
): Promise<{ readonly found: number; readonly sent: number; readonly failed: number }> {
  const now = deps.now ?? (() => new Date());
  const overdue = await deps.queue.overdueUnnotified(options.minutes ?? 3);
  let sent = 0;
  let failed = 0;
  for (const item of overdue.slice(0, options.maxAlerts ?? 20)) {
    try {
      const outcome = await deps.alert(
        { id: item.id, source: item.source, subject: item.subject, body: item.body, sender: item.sender, receivedAt: item.receivedAt },
        { kind: item.status === "dead" ? "dead" : "overdue", category: item.category, attempts: item.attempts, lastError: item.lastError, now: now() },
      );
      if (outcome === "sent") sent++;
      if (outcome === "failed") failed++;
    } catch (error) {
      failed++;
      deps.logger("error", "overdue_alert_error", { inquiryId: item.id, error: errorName(error) });
    }
  }
  if (overdue.length > 0) deps.logger("warn", "overdue_checked", { found: overdue.length, sent, failed });
  return { found: overdue.length, sent, failed };
}
