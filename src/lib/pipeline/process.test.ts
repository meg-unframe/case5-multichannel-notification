import { describe, expect, it, vi } from "vitest";
import type { ClassificationResult } from "../classify/classify.js";
import type { Logger } from "../log.js";
import type { DispatchResult } from "../notify/dispatch.js";
import type { ClaimedInquiry, QueueStore } from "../queue/worker-store.js";
import { processClaimedInquiry, type ProcessDeps } from "./process.js";

const receivedAt = new Date("2026-11-21T01:00:00Z");
const now = new Date("2026-11-21T01:00:40Z");

const job = (overrides: Partial<ClaimedInquiry> = {}): ClaimedInquiry => ({
  id: "11111111-2222-4333-8444-555555555555",
  source: "line",
  subject: null,
  body: "上の階の騒音がひどいです",
  sender: "U0123",
  receivedAt,
  status: "processing",
  category: null,
  confidence: null,
  reason: null,
  attempts: 1,
  lastError: null,
  lockToken: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  ...overrides,
});

const classified: ClassificationResult = {
  ok: true,
  category: "complaint",
  confidence: 0.95,
  reason: "騒音の苦情",
  needsReview: false,
  model: "claude-opus-5-5",
  usage: { inputTokens: 800, outputTokens: 80 },
};
const allSent: DispatchResult = { allSent: true, retryable: false, outcomes: [] };

function setup(options: { classify?: ClassificationResult; dispatch?: DispatchResult; markFailed?: "failed" | "dead" | null; record?: boolean; notified?: boolean } = {}) {
  const recordClassification = vi.fn<QueueStore["recordClassification"]>(() => Promise.resolve(options.record ?? true));
  const markNotified = vi.fn<QueueStore["markNotified"]>(() => Promise.resolve(options.notified ?? true));
  const markFailed = vi.fn<QueueStore["markFailed"]>(() => Promise.resolve(options.markFailed === undefined ? "failed" : options.markFailed));
  const queue: QueueStore = { claimJobs: vi.fn(), recordClassification, markNotified, markFailed, overdueUnnotified: vi.fn() };
  const classify = vi.fn<ProcessDeps["classify"]>(() => Promise.resolve(options.classify ?? classified));
  const notify = vi.fn<ProcessDeps["notify"]>(() => Promise.resolve(options.dispatch ?? allSent));
  const alert = vi.fn<ProcessDeps["alert"]>(() => Promise.resolve("sent"));
  const logger = vi.fn<Logger>();
  const deps: ProcessDeps = { queue, classify, notify, alert, logger, now: () => now };
  return { recordClassification, markNotified, markFailed, classify, notify, alert, logger, deps };
}

describe("processClaimedInquiry: 正常系", () => {
  it("未分類なら分類して記録し、通知して notified にする", async () => {
    const s = setup();
    const outcome = await processClaimedInquiry(job(), s.deps);

    expect(outcome).toEqual({ inquiryId: job().id, status: "notified", category: "complaint", latencySeconds: 40 });
    expect(s.classify).toHaveBeenCalledWith({ source: "line", subject: null, body: "上の階の騒音がひどいです" });
    expect(s.recordClassification).toHaveBeenCalledWith(job().id, job().lockToken, classified);
    expect(s.notify).toHaveBeenCalledWith(
      expect.objectContaining({ id: job().id, receivedAt }),
      { category: "complaint", confidence: 0.95, reason: "騒音の苦情", needsReview: false },
    );
    expect(s.markNotified).toHaveBeenCalledWith(job().id, job().lockToken);
  });

  it("分類済み（前回の通知が途中で失敗）なら分類し直さず、記録済みの結果で通知する", async () => {
    const s = setup();
    await processClaimedInquiry(job({ status: "processing", category: "viewing", confidence: 0.55, reason: "内見" }), s.deps);
    expect(s.classify).not.toHaveBeenCalled();
    expect(s.recordClassification).not.toHaveBeenCalled();
    expect(s.notify).toHaveBeenCalledWith(expect.anything(), { category: "viewing", confidence: 0.55, reason: "内見", needsReview: true });
  });
});

describe("processClaimedInquiry: 分類の失敗", () => {
  it.each(["retryable", "truncated", "invalid_output"] as const)("%s は mark_failed（既定の上限5回）で再試行に回す", async (kind) => {
    const s = setup({ classify: { ok: false, kind, message: "x" } });
    const outcome = await processClaimedInquiry(job(), s.deps);
    expect(outcome.status).toBe("failed");
    expect(s.markFailed).toHaveBeenCalledWith(job().id, job().lockToken, `classify:${kind}`, 5);
    expect(s.notify).not.toHaveBeenCalled();
    expect(s.alert).not.toHaveBeenCalled();
  });

  it.each(["refusal", "permanent"] as const)("%s は再試行せず、すぐ dead にして「分類できなかった」警告を送る", async (kind) => {
    const s = setup({ classify: { ok: false, kind, message: "x", ...(kind === "permanent" ? { status: 400 } : {}) }, markFailed: "dead" });
    const outcome = await processClaimedInquiry(job(), s.deps);
    expect(outcome.status).toBe("dead");
    expect(s.markFailed).toHaveBeenCalledWith(job().id, job().lockToken, kind === "permanent" ? "classify:permanent:400" : "classify:refusal", 1);
    expect(s.alert).toHaveBeenCalledWith(expect.objectContaining({ id: job().id }), expect.objectContaining({ kind: "unclassifiable", category: null }));
  });

  it("再試行の上限に達して dead になったら「通知をあきらめた」警告を送る", async () => {
    const s = setup({ classify: { ok: false, kind: "retryable", message: "x" }, markFailed: "dead" });
    await processClaimedInquiry(job({ attempts: 5 }), s.deps);
    expect(s.alert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: "dead", attempts: 5, lastError: "classify:retryable" }));
  });

  it("分類結果の記録で lock_token が合わなければ通知しない（別の処理が取り直した）", async () => {
    const s = setup({ record: false });
    const outcome = await processClaimedInquiry(job(), s.deps);
    expect(outcome.status).toBe("lost_lock");
    expect(s.notify).not.toHaveBeenCalled();
  });
});

describe("processClaimedInquiry: 通知の失敗", () => {
  const partial: DispatchResult = {
    allSent: false,
    retryable: true,
    outcomes: [
      { channel: "line_manager", status: "failed", retryable: true, error: "http_500" },
      { channel: "slack", status: "sent", externalRef: "ts" },
    ],
  };

  it("一部でも送れなければ mark_failed（失敗した通知先とエラーを記録）", async () => {
    const s = setup({ dispatch: partial });
    const outcome = await processClaimedInquiry(job(), s.deps);
    expect(outcome).toEqual({ inquiryId: job().id, status: "failed", category: "complaint" });
    expect(s.markFailed).toHaveBeenCalledWith(job().id, job().lockToken, "notify:line_manager:http_500", 5);
    expect(s.markNotified).not.toHaveBeenCalled();
  });

  it("通知の失敗で dead になったら警告を送る", async () => {
    const s = setup({ dispatch: partial, markFailed: "dead" });
    await processClaimedInquiry(job({ attempts: 5 }), s.deps);
    expect(s.alert).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: "dead", category: "complaint" }));
  });

  it("mark_failed で lock_token が合わなければ lost_lock（警告も送らない）", async () => {
    const s = setup({ dispatch: partial, markFailed: null });
    const outcome = await processClaimedInquiry(job(), s.deps);
    expect(outcome.status).toBe("lost_lock");
    expect(s.alert).not.toHaveBeenCalled();
  });

  it("通知完了の記録で lock_token が合わなければ lost_lock", async () => {
    const s = setup({ notified: false });
    expect((await processClaimedInquiry(job(), s.deps)).status).toBe("lost_lock");
  });
});

describe("processClaimedInquiry: 例外", () => {
  it("データベースの障害などの例外は mark_failed に記録して再試行に回す", async () => {
    const s = setup();
    s.notify.mockRejectedValueOnce(new Error("db down"));
    const outcome = await processClaimedInquiry(job(), s.deps);
    expect(outcome.status).toBe("failed");
    expect(s.markFailed).toHaveBeenCalledWith(job().id, job().lockToken, "exception:Error", 5);
  });

  it("mark_failed も失敗したら例外を投げずに failed を返す（ロック期限切れ後に取り直される）", async () => {
    const s = setup();
    s.notify.mockRejectedValueOnce(new Error("db down"));
    s.markFailed.mockRejectedValueOnce(new Error("db down"));
    await expect(processClaimedInquiry(job(), s.deps)).resolves.toMatchObject({ status: "failed" });
    expect(s.logger).toHaveBeenCalledWith("error", "inquiry_mark_failed_error", expect.anything());
  });

  it("ログに本文と送信者を出さない", async () => {
    const s = setup({ dispatch: { allSent: false, retryable: true, outcomes: [] } });
    await processClaimedInquiry(job(), s.deps);
    const logged = JSON.stringify(s.logger.mock.calls);
    expect(logged).not.toContain("騒音");
    expect(logged).not.toContain("U0123");
  });
});
