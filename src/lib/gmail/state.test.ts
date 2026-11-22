import { describe, expect, it, vi } from "vitest";
import { createSupabaseGmailState, GmailStateError } from "./state.js";

function fakeDb(options: {
  select?: { data: unknown; error: unknown };
  list?: { data: unknown; error: unknown };
  rpc?: { data: unknown; error: unknown };
}) {
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    order: vi.fn(() => Promise.resolve(options.list ?? { data: [], error: null })),
    maybeSingle: vi.fn(() => Promise.resolve(options.select ?? { data: null, error: null })),
  };
  return {
    chain,
    from: vi.fn(() => chain),
    rpc: vi.fn(() => Promise.resolve(options.rpc ?? { data: null, error: null })),
  };
}

describe("createSupabaseGmailState", () => {
  it("取り込み位置を小文字のメールアドレスで読み、文字列で返す", async () => {
    const db = fakeDb({ select: { data: { last_history_id: 12345 }, error: null } });
    const state = createSupabaseGmailState(db as never);
    await expect(state.getLastHistoryId("Inbox@Example.com")).resolves.toBe("12345");
    expect(db.from).toHaveBeenCalledWith("gmail_sync_state");
    expect(db.chain.eq).toHaveBeenCalledWith("email_address", "inbox@example.com");
  });

  it("記録がなければ null", async () => {
    const state = createSupabaseGmailState(fakeDb({ select: { data: null, error: null } }) as never);
    await expect(state.getLastHistoryId("inbox@example.com")).resolves.toBeNull();
  });

  it("読み込みエラーはコードだけを含む GmailStateError", async () => {
    const state = createSupabaseGmailState(fakeDb({ select: { data: null, error: { code: "42501", message: "detail" } } }) as never);
    await expect(state.getLastHistoryId("inbox@example.com")).rejects.toThrow(/42501/);
  });

  it("advance_gmail_history を呼び、更新後の値を返す", async () => {
    const db = fakeDb({ rpc: { data: 200, error: null } });
    const state = createSupabaseGmailState(db as never);
    await expect(state.advance("Inbox@Example.com", "200")).resolves.toBe("200");
    expect(db.rpc).toHaveBeenCalledWith("advance_gmail_history", { p_email: "inbox@example.com", p_history_id: 200 });
  });

  it("扱える範囲を超える historyId はエラー（精度が落ちるため送らない）", async () => {
    const db = fakeDb({});
    const state = createSupabaseGmailState(db as never);
    await expect(state.advance("inbox@example.com", "18446744073709551615")).rejects.toBeInstanceOf(GmailStateError);
    await expect(state.advance("inbox@example.com", "12a")).rejects.toBeInstanceOf(GmailStateError);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("記録されているアカウントの一覧を返す", async () => {
    const db = fakeDb({ list: { data: [{ email_address: "a@example.com" }, { email_address: "b@example.com" }], error: null } });
    await expect(createSupabaseGmailState(db as never).listEmailAddresses()).resolves.toEqual(["a@example.com", "b@example.com"]);
    expect(db.chain.select).toHaveBeenCalledWith("email_address");
  });

  it("watch の記録は record_gmail_watch を呼ぶ", async () => {
    const db = fakeDb({ rpc: { data: null, error: null } });
    await createSupabaseGmailState(db as never).recordWatch("Inbox@Example.com", "1000", new Date("2026-11-28T00:00:00Z"));
    expect(db.rpc).toHaveBeenCalledWith("record_gmail_watch", {
      p_email: "inbox@example.com",
      p_history_id: 1000,
      p_expiration: "2026-11-28T00:00:00.000Z",
    });
  });

  it("watch の記録に失敗したら GmailStateError", async () => {
    const state = createSupabaseGmailState(fakeDb({ rpc: { data: null, error: { code: "42501" } } }) as never);
    await expect(state.recordWatch("a@example.com", "1", new Date())).rejects.toThrow(/42501/);
  });

  it("更新エラーは GmailStateError", async () => {
    const state = createSupabaseGmailState(fakeDb({ rpc: { data: null, error: { code: "PGRST202" } } }) as never);
    await expect(state.advance("inbox@example.com", "1")).rejects.toThrow(/PGRST202/);
  });
});
