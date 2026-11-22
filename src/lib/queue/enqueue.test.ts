import { describe, expect, it, vi } from "vitest";
import { createSupabaseEnqueue, LIMITS, QueueError, toRpcArgs, truncateChars, type NewInquiry } from "./enqueue.js";

const base: NewInquiry = {
  source: "line",
  externalId: "line-msg-1",
  body: "空室はありますか",
  receivedAt: new Date("2026-11-21T01:02:03.000Z"),
  sender: "U0123",
  subject: null,
};

describe("truncateChars", () => {
  it("上限以内ならそのまま", () => {
    expect(truncateChars("あいう", 3)).toBe("あいう");
  });
  it("サロゲートペアを1文字と数えて切り詰める", () => {
    expect(truncateChars("🏠🏠🏠", 2)).toBe("🏠🏠");
  });
});

describe("toRpcArgs", () => {
  it("データベースの引数に変換する", () => {
    expect(toRpcArgs(base)).toEqual({
      p_source: "line",
      p_external_id: "line-msg-1",
      p_body: "空室はありますか",
      p_received_at: "2026-11-21T01:02:03.000Z",
      p_sender: "U0123",
    });
  });

  it("空の送信者・件名は渡さない", () => {
    const args = toRpcArgs({ ...base, sender: "  ", subject: "" });
    expect(args).not.toHaveProperty("p_sender");
    expect(args).not.toHaveProperty("p_subject");
  });

  it("件名があれば渡す", () => {
    expect(toRpcArgs({ ...base, source: "gmail", subject: " 査定 " }).p_subject).toBe("査定");
  });

  it("本文が空なら代わりの文言を入れる", () => {
    expect(toRpcArgs({ ...base, body: "  \n" }).p_body).toBe("（本文なし）");
  });

  it("長い本文・件名・送信者を上限で切り詰める", () => {
    const args = toRpcArgs({
      ...base,
      body: "本".repeat(LIMITS.body + 5),
      subject: "件".repeat(LIMITS.subject + 5),
      sender: "s".repeat(LIMITS.sender + 5),
    });
    expect([...args.p_body]).toHaveLength(LIMITS.body);
    expect([...(args.p_subject ?? "")]).toHaveLength(LIMITS.subject);
    expect(args.p_sender).toHaveLength(LIMITS.sender);
  });

  it("外部IDが空・長すぎる場合はエラー", () => {
    expect(() => toRpcArgs({ ...base, externalId: " " })).toThrow(QueueError);
    expect(() => toRpcArgs({ ...base, externalId: "x".repeat(LIMITS.externalId + 1) })).toThrow(QueueError);
  });

  it("受信時刻が不正ならエラー", () => {
    expect(() => toRpcArgs({ ...base, receivedAt: new Date(Number.NaN) })).toThrow(QueueError);
  });
});

describe("createSupabaseEnqueue", () => {
  function fakeDb(result: { data: unknown; error: unknown }) {
    return { rpc: vi.fn(() => Promise.resolve(result)) };
  }

  it("enqueue_inquiry を呼んで結果を返す", async () => {
    const db = fakeDb({ data: [{ inquiry_id: "id-1", inserted: true }], error: null });
    const enqueue = createSupabaseEnqueue(db as never);
    await expect(enqueue(base)).resolves.toEqual({ inquiryId: "id-1", inserted: true });
    expect(db.rpc).toHaveBeenCalledWith("enqueue_inquiry", toRpcArgs(base));
  });

  it("重複なら inserted = false をそのまま返す", async () => {
    const enqueue = createSupabaseEnqueue(fakeDb({ data: [{ inquiry_id: "id-1", inserted: false }], error: null }) as never);
    await expect(enqueue(base)).resolves.toEqual({ inquiryId: "id-1", inserted: false });
  });

  it("データベースのエラーはコードだけを含む QueueError にする", async () => {
    const enqueue = createSupabaseEnqueue(
      fakeDb({ data: null, error: { code: "42501", message: "permission denied for 本文の一部" } }) as never,
    );
    const error = await enqueue(base).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(QueueError);
    expect((error as Error).message).toContain("42501");
    expect((error as Error).message).not.toContain("本文の一部");
  });

  it("戻り値の形式が違えば QueueError", async () => {
    const enqueue = createSupabaseEnqueue(fakeDb({ data: [], error: null }) as never);
    await expect(enqueue(base)).rejects.toBeInstanceOf(QueueError);
  });
});
