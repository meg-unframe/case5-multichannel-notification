import { describe, expect, it, vi } from "vitest";
import { createSupabaseQueueStore, QueueStoreError, toQueuedInquiry } from "./worker-store.js";

const row = {
  id: "11111111-2222-4333-8444-555555555555",
  source: "line",
  subject: null,
  body: "騒音がひどい",
  sender: "U0123",
  received_at: "2026-11-21T01:00:00+00:00",
  status: "processing",
  category: null,
  confidence: null,
  reason: null,
  attempts: 1,
  last_error: null,
  lock_token: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
};

const fakeDb = (result: { data: unknown; error: unknown }) => ({ rpc: vi.fn(() => Promise.resolve(result)) });

describe("toQueuedInquiry", () => {
  it("データベースの行を変換する", () => {
    expect(toQueuedInquiry({ ...row, category: "complaint", confidence: 0.9, reason: "苦情" })).toMatchObject({
      id: row.id,
      source: "line",
      receivedAt: new Date("2026-11-21T01:00:00Z"),
      status: "processing",
      category: "complaint",
      confidence: 0.9,
      attempts: 1,
    });
  });
  it("想定外の分類は null にする", () => {
    expect(toQueuedInquiry({ ...row, category: "management" }).category).toBeNull();
  });
  it("想定外の送信元・状態はエラー", () => {
    expect(() => toQueuedInquiry({ ...row, source: "email" })).toThrow(QueueStoreError);
    expect(() => toQueuedInquiry({ ...row, status: "unknown" })).toThrow(QueueStoreError);
  });
});

describe("createSupabaseQueueStore", () => {
  it("claim_jobs を呼び、lock_token 付きで返す", async () => {
    const db = fakeDb({ data: [row], error: null });
    const jobs = await createSupabaseQueueStore(db as never).claimJobs({ limit: 3, lockSeconds: 120, complaintOverdueSeconds: 180 });
    expect(db.rpc).toHaveBeenCalledWith("claim_jobs", { p_limit: 3, p_lock_seconds: 120, p_complaint_overdue_seconds: 180 });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.lockToken).toBe(row.lock_token);
  });

  it("確保した行に lock_token がなければエラー", async () => {
    const store = createSupabaseQueueStore(fakeDb({ data: [{ ...row, lock_token: null }], error: null }) as never);
    await expect(store.claimJobs({ limit: 1, lockSeconds: 120, complaintOverdueSeconds: 180 })).rejects.toBeInstanceOf(QueueStoreError);
  });

  it("record_classification・mark_notified の結果を返す", async () => {
    const db = fakeDb({ data: true, error: null });
    const store = createSupabaseQueueStore(db as never);
    await expect(store.recordClassification(row.id, row.lock_token, { category: "complaint", confidence: 0.9, reason: "苦情" })).resolves.toBe(true);
    expect(db.rpc).toHaveBeenCalledWith("record_classification", {
      p_id: row.id,
      p_lock_token: row.lock_token,
      p_category: "complaint",
      p_confidence: 0.9,
      p_reason: "苦情",
    });
    await expect(store.markNotified(row.id, row.lock_token)).resolves.toBe(true);
  });

  it("mark_failed は上限回数を指定でき、状態を返す", async () => {
    const db = fakeDb({ data: "dead", error: null });
    const store = createSupabaseQueueStore(db as never);
    await expect(store.markFailed(row.id, row.lock_token, "classify:refusal", 1)).resolves.toBe("dead");
    expect(db.rpc).toHaveBeenCalledWith("mark_failed", { p_id: row.id, p_lock_token: row.lock_token, p_error: "classify:refusal", p_max_attempts: 1 });
  });

  it("mark_failed で上限回数を省略したら渡さない（データベースの既定値5回）", async () => {
    const db = fakeDb({ data: "failed", error: null });
    await createSupabaseQueueStore(db as never).markFailed(row.id, row.lock_token, "x");
    expect(db.rpc).toHaveBeenCalledWith("mark_failed", { p_id: row.id, p_lock_token: row.lock_token, p_error: "x" });
  });

  it("lock_token が一致しなければ mark_failed は null", async () => {
    await expect(createSupabaseQueueStore(fakeDb({ data: null, error: null }) as never).markFailed(row.id, "x", "e")).resolves.toBeNull();
  });

  it("overdue_unnotified を呼ぶ", async () => {
    const db = fakeDb({ data: [{ ...row, status: "dead", lock_token: null }], error: null });
    const items = await createSupabaseQueueStore(db as never).overdueUnnotified(3);
    expect(db.rpc).toHaveBeenCalledWith("overdue_unnotified", { p_minutes: 3 });
    expect(items[0]?.status).toBe("dead");
  });

  it("データベースのエラーはコードだけを含む QueueStoreError", async () => {
    const store = createSupabaseQueueStore(fakeDb({ data: null, error: { code: "42501", message: "detail" } }) as never);
    await expect(store.markNotified(row.id, row.lock_token)).rejects.toThrow(/mark_notified.*42501/);
  });
});
