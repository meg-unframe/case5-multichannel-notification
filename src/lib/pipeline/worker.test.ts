import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../log.js";
import type { ClaimedInquiry, QueuedInquiry, QueueStore } from "../queue/worker-store.js";
import { alertOverdue, runWorker, WORKER_DEFAULTS, type WorkerDeps } from "./worker.js";

const baseJob: ClaimedInquiry = {
  id: "id-0",
  source: "line",
  subject: null,
  body: "本文",
  sender: null,
  receivedAt: new Date("2026-11-21T01:00:00Z"),
  status: "processing",
  category: "rental",
  confidence: 0.9,
  reason: "賃貸",
  attempts: 1,
  lastError: null,
  lockToken: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
};

function setup(available: number, options: { clockStep?: number } = {}) {
  let remaining = available;
  let seq = 0;
  const claimJobs = vi.fn<QueueStore["claimJobs"]>(({ limit }) => {
    const n = Math.min(limit, remaining);
    remaining -= n;
    return Promise.resolve(Array.from({ length: n }, () => ({ ...baseJob, id: `id-${++seq}` })));
  });
  let t = 0;
  const notify = vi.fn<WorkerDeps["notify"]>(() => Promise.resolve({ allSent: true, retryable: false, outcomes: [] }));
  const deps: WorkerDeps = {
    queue: {
      claimJobs,
      recordClassification: vi.fn(() => Promise.resolve(true)),
      markNotified: vi.fn(() => Promise.resolve(true)),
      markFailed: vi.fn(() => Promise.resolve("failed" as const)),
      overdueUnnotified: vi.fn(() => Promise.resolve([])),
    },
    classify: vi.fn(),
    notify,
    alert: vi.fn(() => Promise.resolve("sent" as const)),
    logger: vi.fn<Logger>(),
    clock: () => (t += options.clockStep ?? 0),
  };
  return { deps, claimJobs, notify };
}

describe("runWorker", () => {
  it("同時に処理する件数ずつ確保し、合計の上限まで処理する", async () => {
    const s = setup(20);
    const summary = await runWorker({ limit: 10, concurrency: 3 }, s.deps);
    expect(s.claimJobs.mock.calls.map((c) => c[0].limit)).toEqual([3, 3, 3, 1]);
    expect(summary).toMatchObject({ claimed: 10, notified: 10, stoppedByDeadline: false });
  });

  it("確保の条件（ロック120秒・クレームの見張り180秒）を渡す", async () => {
    const s = setup(1);
    await runWorker({}, s.deps);
    expect(s.claimJobs).toHaveBeenCalledWith({
      limit: WORKER_DEFAULTS.concurrency,
      lockSeconds: 120,
      complaintOverdueSeconds: 180,
    });
  });

  it("確保できるものがなくなったら終わる", async () => {
    const s = setup(4);
    const summary = await runWorker({ limit: 10, concurrency: 3 }, s.deps);
    expect(summary.claimed).toBe(4);
    expect(s.claimJobs).toHaveBeenCalledTimes(3); // 3件・1件・0件
  });

  it("打ち切り時刻を過ぎたら新しく確保しない", async () => {
    const s = setup(20, { clockStep: 100_000 });
    const summary = await runWorker({ limit: 10, concurrency: 3, budgetMs: 240_000 }, s.deps);
    expect(summary.stoppedByDeadline).toBe(true);
    expect(summary.claimed).toBeLessThan(10);
  });

  it("キューが空なら何もしない（ログも出さない）", async () => {
    const s = setup(0);
    const summary = await runWorker({}, s.deps);
    expect(summary.claimed).toBe(0);
    expect(s.notify).not.toHaveBeenCalled();
    expect(s.deps.logger).not.toHaveBeenCalled();
  });
});

describe("alertOverdue", () => {
  const item = (id: string, status: QueuedInquiry["status"]): QueuedInquiry => ({ ...baseJob, id, status, category: null, attempts: 2, lastError: "x" });

  it("未通知のものに overdue、dead には dead の警告を送る", async () => {
    const alert = vi.fn(() => Promise.resolve("sent" as const));
    const queue = { overdueUnnotified: vi.fn(() => Promise.resolve([item("a", "failed"), item("b", "dead")])) };
    const result = await alertOverdue({ queue, alert, logger: vi.fn<Logger>() });
    expect(queue.overdueUnnotified).toHaveBeenCalledWith(3);
    expect(alert.mock.calls.map((c: unknown[]) => (c[1] as { kind: string }).kind)).toEqual(["overdue", "dead"]);
    expect(result).toEqual({ found: 2, sent: 2, failed: 0 });
  });

  it("送信済みは数えず、失敗は数える。例外が出てもほかの警告は続ける", async () => {
    const alert = vi
      .fn()
      .mockResolvedValueOnce("already_sent")
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValueOnce("failed");
    const queue = { overdueUnnotified: vi.fn(() => Promise.resolve([item("a", "failed"), item("b", "failed"), item("c", "failed")])) };
    const result = await alertOverdue({ queue, alert, logger: vi.fn<Logger>() });
    expect(result).toEqual({ found: 3, sent: 0, failed: 2 });
  });

  it("1回の警告は最大20件", async () => {
    const alert = vi.fn(() => Promise.resolve("sent" as const));
    const queue = { overdueUnnotified: vi.fn(() => Promise.resolve(Array.from({ length: 25 }, (_, i) => item(`x${i}`, "failed")))) };
    await alertOverdue({ queue, alert, logger: vi.fn<Logger>() });
    expect(alert).toHaveBeenCalledTimes(20);
  });
});
