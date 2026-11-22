import { describe, expect, it, vi } from "vitest";
import { createSupabaseNotificationStore, NotificationStoreError } from "./store.js";

const fakeDb = (result: { data: unknown; error: unknown }) => ({ rpc: vi.fn(() => Promise.resolve(result)) });
const ID = "11111111-2222-4333-8444-555555555555";

describe("createSupabaseNotificationStore", () => {
  it("begin_notification の結果を返す", async () => {
    const db = fakeDb({ data: true, error: null });
    await expect(createSupabaseNotificationStore(db as never).begin(ID, "line_manager")).resolves.toBe(true);
    expect(db.rpc).toHaveBeenCalledWith("begin_notification", { p_inquiry_id: ID, p_channel: "line_manager" });
  });

  it("送信済みなら false", async () => {
    await expect(createSupabaseNotificationStore(fakeDb({ data: false, error: null }) as never).begin(ID, "slack")).resolves.toBe(false);
  });

  it("成功を記録する（外部IDがあれば渡す）", async () => {
    const db = fakeDb({ data: true, error: null });
    await createSupabaseNotificationStore(db as never).finish(ID, "slack", { ok: true, externalRef: "1795.0001" });
    expect(db.rpc).toHaveBeenCalledWith("finish_notification", { p_inquiry_id: ID, p_channel: "slack", p_ok: true, p_external_ref: "1795.0001" });
  });

  it("外部IDがなければ渡さない", async () => {
    const db = fakeDb({ data: true, error: null });
    await createSupabaseNotificationStore(db as never).finish(ID, "slack", { ok: true, externalRef: null });
    expect(db.rpc).toHaveBeenCalledWith("finish_notification", { p_inquiry_id: ID, p_channel: "slack", p_ok: true });
  });

  it("失敗を記録する", async () => {
    const db = fakeDb({ data: true, error: null });
    await createSupabaseNotificationStore(db as never).finish(ID, "slack_review", { ok: false, error: "channel_not_found" });
    expect(db.rpc).toHaveBeenCalledWith("finish_notification", { p_inquiry_id: ID, p_channel: "slack_review", p_ok: false, p_error: "channel_not_found" });
  });

  it("データベースのエラーはコードだけを含む NotificationStoreError", async () => {
    const store = createSupabaseNotificationStore(fakeDb({ data: null, error: { code: "23514", message: "detail" } }) as never);
    await expect(store.begin(ID, "slack")).rejects.toBeInstanceOf(NotificationStoreError);
    await expect(store.finish(ID, "slack", { ok: true, externalRef: null })).rejects.toThrow(/23514/);
  });
});
