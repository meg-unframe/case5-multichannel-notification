import { describe, expect, it, vi } from "vitest";
import { createSlackClient } from "./slack.js";

const message = { text: "代わりのテキスト", blocks: [{ type: "section", text: { type: "mrkdwn", text: "本文" } }] };

function fakeFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  return vi.fn<typeof fetch>(() => Promise.resolve(new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers })));
}

describe("createSlackClient", () => {
  it("chat.postMessage を Bearer トークン・JSON で呼び、ts を返す", async () => {
    const fetchMock = fakeFetch(200, { ok: true, channel: "C0000000004", ts: "1795000000.000100" });
    const result = await createSlackClient({ token: "xoxb-test", fetch: fetchMock }).postMessage("C0000000004", message);

    expect(result).toEqual({ ok: true, externalRef: "1795000000.000100" });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://slack.com/api/chat.postMessage");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toMatchObject({ authorization: "Bearer xoxb-test", "content-type": "application/json; charset=utf-8" });
    expect(JSON.parse(init?.body as string)).toEqual({
      channel: "C0000000004",
      text: message.text,
      blocks: message.blocks,
      unfurl_links: false,
      unfurl_media: false,
    });
  });

  it("HTTP 429 は Retry-After 付きの retryable", async () => {
    const result = await createSlackClient({ token: "t", fetch: fakeFetch(429, "", { "retry-after": "30" }) }).postMessage("C1", message);
    expect(result).toEqual({ ok: false, retryable: true, error: "http_429", retryAfterSeconds: 30 });
  });

  it("HTTP 5xx は retryable、4xx は retryable ではない", async () => {
    await expect(createSlackClient({ token: "t", fetch: fakeFetch(503, "") }).postMessage("C1", message)).resolves.toMatchObject({ ok: false, retryable: true, error: "http_503" });
    await expect(createSlackClient({ token: "t", fetch: fakeFetch(400, "") }).postMessage("C1", message)).resolves.toMatchObject({ ok: false, retryable: false, error: "http_400" });
  });

  it.each(["ratelimited", "internal_error", "fatal_error", "service_unavailable"])("ok: false の %s は retryable", async (code) => {
    const result = await createSlackClient({ token: "t", fetch: fakeFetch(200, { ok: false, error: code }) }).postMessage("C1", message);
    expect(result).toEqual({ ok: false, retryable: true, error: code });
  });

  it.each(["channel_not_found", "not_in_channel", "invalid_auth", "token_revoked", "invalid_blocks"])("ok: false の %s は設定の見直しが必要（retryable ではない）", async (code) => {
    const result = await createSlackClient({ token: "t", fetch: fakeFetch(200, { ok: false, error: code }) }).postMessage("C1", message);
    expect(result).toEqual({ ok: false, retryable: false, error: code });
  });

  it("接続エラー・タイムアウトは retryable", async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.reject(new DOMException("timeout", "TimeoutError")));
    const result = await createSlackClient({ token: "t", fetch: fetchMock }).postMessage("C1", message);
    expect(result).toEqual({ ok: false, retryable: true, error: "network:TimeoutError" });
  });

  it("JSON でない応答は retryable", async () => {
    const result = await createSlackClient({ token: "t", fetch: fakeFetch(200, "<html>") }).postMessage("C1", message);
    expect(result).toEqual({ ok: false, retryable: true, error: "invalid_response" });
  });

  it("想定外の形式のエラーコードは unknown_error にする（記録にそのまま残さない）", async () => {
    const result = await createSlackClient({ token: "t", fetch: fakeFetch(200, { ok: false, error: "Bearer xoxb-secret!!" }) }).postMessage("C1", message);
    expect(result).toEqual({ ok: false, retryable: false, error: "unknown_error" });
  });
});
