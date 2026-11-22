import { describe, expect, it, vi } from "vitest";
import { createLinePushClient } from "./line.js";

const RETRY_KEY = "11111111-2222-4333-8444-555555555555";
const TO = "U0123456789abcdef0123456789abcdef";

function fakeFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  return vi.fn<typeof fetch>(() => Promise.resolve(new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers })));
}

const push = (fetchMock: typeof fetch, retryKey = RETRY_KEY) =>
  createLinePushClient({ channelAccessToken: "test-line-token", fetch: fetchMock }).pushText({ to: TO, text: "【緊急】テスト", retryKey });

describe("createLinePushClient", () => {
  it("プッシュ API を Bearer トークン・再送防止キー付きで呼び、送信 ID を返す", async () => {
    const fetchMock = fakeFetch(200, { sentMessages: [{ id: "461230966842064897", quoteToken: "q" }] });
    const result = await push(fetchMock);

    expect(result).toEqual({ ok: true, externalRef: "461230966842064897" });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://api.line.me/v2/bot/message/push");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({
      authorization: "Bearer test-line-token",
      "content-type": "application/json",
      "x-line-retry-key": RETRY_KEY,
    });
    expect(JSON.parse(init?.body as string)).toEqual({ to: TO, messages: [{ type: "text", text: "【緊急】テスト" }] });
  });

  it("409（同じ再送防止キーで受け付け済み）は成功として扱う", async () => {
    const result = await push(fakeFetch(409, { message: "The retry key is already accepted" }, { "x-line-accepted-request-id": "req-1" }));
    expect(result).toEqual({ ok: true, externalRef: "req-1" });
  });

  it("500 は retryable", async () => {
    await expect(push(fakeFetch(500, {}))).resolves.toEqual({ ok: false, retryable: true, error: "http_500" });
  });

  it("接続エラー・タイムアウトは retryable", async () => {
    const result = await push(vi.fn<typeof fetch>(() => Promise.reject(new DOMException("timeout", "TimeoutError"))));
    expect(result).toEqual({ ok: false, retryable: true, error: "network:TimeoutError" });
  });

  it("429（レート制限）は retryable", async () => {
    await expect(push(fakeFetch(429, { message: "Too Many Requests" }))).resolves.toEqual({ ok: false, retryable: true, error: "http_429" });
  });

  it("429（月の送信上限）は retryable ではない", async () => {
    await expect(push(fakeFetch(429, { message: "You have reached your monthly limit." }))).resolves.toEqual({
      ok: false,
      retryable: false,
      error: "monthly_limit",
    });
  });

  it.each([400, 401, 403])("%s は retryable ではない", async (status) => {
    await expect(push(fakeFetch(status, { message: "error" }))).resolves.toEqual({ ok: false, retryable: false, error: `http_${status}` });
  });

  it("再送防止キーが UUID でなければ送らない", async () => {
    const fetchMock = fakeFetch(200, {});
    await expect(push(fetchMock, "not-a-uuid")).resolves.toEqual({ ok: false, retryable: false, error: "invalid_retry_key" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
