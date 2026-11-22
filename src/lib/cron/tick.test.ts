import { describe, expect, it, vi } from "vitest";
import { GmailApiError } from "../gmail/api.js";
import type { Logger } from "../log.js";
import type { WorkerSummary } from "../pipeline/worker.js";
import { handleTick, runTick, syncAllGmail, type TickDeps } from "./tick.js";

const SECRET = "s".repeat(40);
const emptySummary: WorkerSummary = { claimed: 0, notified: 0, failed: 0, dead: 0, lostLock: 0, stoppedByDeadline: false, outcomes: [] };

function setup(overrides: Partial<TickDeps> = {}) {
  const order: string[] = [];
  const background: Promise<unknown>[] = [];
  const deps: TickDeps = {
    secret: SECRET,
    runInBackground: vi.fn((task: Promise<unknown>) => {
      background.push(task);
    }),
    syncGmail: vi.fn(() => {
      order.push("gmail");
      return Promise.resolve(0);
    }),
    runWorker: vi.fn(() => {
      order.push("worker");
      return Promise.resolve(emptySummary);
    }),
    alertOverdue: vi.fn(() => {
      order.push("overdue");
      return Promise.resolve();
    }),
    logger: vi.fn<Logger>(),
    ...overrides,
  };
  return { deps, order, flush: () => Promise.all(background) };
}

const tickRequest = (authorization: string | null, method = "POST") =>
  new Request("https://example.com/api/cron/tick", { method, ...(authorization ? { headers: { authorization } } : {}) });

describe("handleTick", () => {
  it("正しい秘密トークンなら 202 をすぐ返し、処理は応答後に行う", async () => {
    const s = setup();
    const response = await handleTick(tickRequest(`Bearer ${SECRET}`), s.deps);
    expect(response.status).toBe(202);
    expect(s.deps.runInBackground).toHaveBeenCalledTimes(1);
    await s.flush();
    expect(s.order).toEqual(["gmail", "worker", "overdue"]);
  });

  it("秘密トークンが違えば 401 で、何もしない", async () => {
    const s = setup();
    const response = await handleTick(tickRequest("Bearer wrong"), s.deps);
    expect(response.status).toBe(401);
    expect(s.deps.runInBackground).not.toHaveBeenCalled();
  });

  it("Authorization ヘッダーがなければ 401", async () => {
    const s = setup();
    expect((await handleTick(tickRequest(null), s.deps)).status).toBe(401);
  });

  it("POST 以外は 405", async () => {
    const s = setup();
    expect((await handleTick(tickRequest(`Bearer ${SECRET}`, "GET"), s.deps)).status).toBe(405);
  });
});

describe("runTick", () => {
  it("Gmail の変数がなければ取りこぼし確認だけ飛ばす", async () => {
    const s = setup({ syncGmail: undefined });
    await runTick(s.deps);
    expect(s.order).toEqual(["worker", "overdue"]);
  });

  it("1つの手順が失敗しても、ほかの手順は続ける", async () => {
    const s = setup({
      syncGmail: vi.fn(() => Promise.reject(new Error("gmail down"))),
      runWorker: vi.fn(() => Promise.reject(new Error("db down"))),
    });
    await runTick(s.deps);
    expect(s.deps.alertOverdue).toHaveBeenCalledTimes(1);
    expect(s.deps.logger).toHaveBeenCalledWith("error", "tick_gmail_sync_failed", { error: "Error" });
    expect(s.deps.logger).toHaveBeenCalledWith("error", "tick_worker_failed", { error: "Error" });
  });
});

describe("syncAllGmail", () => {
  it("記録されているアカウントごとに差分を取り込み、1つ失敗してもほかは続ける", async () => {
    const listHistory = vi
      .fn()
      .mockRejectedValueOnce(new GmailApiError(503, "unavailable"))
      .mockResolvedValueOnce({ history: [{ id: "201", messagesAdded: [{ message: { id: "m1", labelIds: ["INBOX"] } }] }], historyId: "201" });
    const getMessage = vi.fn(() =>
      Promise.resolve({ id: "m1", labelIds: ["INBOX"], payload: { mimeType: "text/plain", body: { data: Buffer.from("本文").toString("base64url") } } }),
    );
    const logger = vi.fn<Logger>();
    const inserted = await syncAllGmail({
      api: { listHistory, getMessage },
      state: { getLastHistoryId: () => Promise.resolve("100"), advance: (_e, h) => Promise.resolve(h) },
      watchStore: { listEmailAddresses: () => Promise.resolve(["a@example.com", "b@example.com"]) },
      enqueue: () => Promise.resolve({ inquiryId: "inq-1", inserted: true }),
      logger,
    });
    expect(inserted).toBe(1);
    expect(logger).toHaveBeenCalledWith("error", "tick_gmail_sync_account_failed", { error: "GmailApiError", status: 503 });
  });

  it("アカウントが記録されていなければ何もしない（watch の登録前）", async () => {
    const listHistory = vi.fn();
    const inserted = await syncAllGmail({
      api: { listHistory, getMessage: vi.fn() },
      state: { getLastHistoryId: vi.fn(), advance: vi.fn() },
      watchStore: { listEmailAddresses: () => Promise.resolve([]) },
      enqueue: vi.fn(),
      logger: vi.fn<Logger>(),
    });
    expect(inserted).toBe(0);
    expect(listHistory).not.toHaveBeenCalled();
  });
});
