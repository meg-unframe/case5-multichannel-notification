import { describe, expect, it, vi } from "vitest";
import { createGmailApi, GmailApiError } from "./api.js";

function fakeFetch(status: number, body: unknown) {
  return vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
}

const getAccessToken = () => Promise.resolve("test-access-token");

describe("createGmailApi", () => {
  it("history.list を正しい URL・トークンで呼ぶ", async () => {
    const fetchMock = fakeFetch(200, { history: [{ id: "101", messagesAdded: [{ message: { id: "m1", labelIds: ["INBOX"] } }] }], historyId: "105" });
    const api = createGmailApi({ getAccessToken, fetch: fetchMock });
    const page = await api.listHistory("100", "next-token");

    expect(page.historyId).toBe("105");
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    const u = url as URL;
    expect(u.origin + u.pathname).toBe("https://gmail.googleapis.com/gmail/v1/users/me/history");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      startHistoryId: "100",
      historyTypes: "messageAdded",
      labelId: "INBOX",
      maxResults: "100",
      pageToken: "next-token",
    });
    expect((init?.headers as Record<string, string>).authorization).toBe("Bearer test-access-token");
  });

  it("history.list の 404（履歴が古すぎる）は status 付きの GmailApiError", async () => {
    const api = createGmailApi({ getAccessToken, fetch: fakeFetch(404, { error: {} }) });
    const error = await api.listHistory("1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GmailApiError);
    expect((error as GmailApiError).status).toBe(404);
  });

  it("messages.get は format=full で呼ぶ", async () => {
    const fetchMock = fakeFetch(200, { id: "m1", labelIds: ["INBOX"], internalDate: "1795000000000", payload: { mimeType: "text/plain" } });
    const api = createGmailApi({ getAccessToken, fetch: fetchMock });
    const message = await api.getMessage("m1");
    expect(message?.id).toBe("m1");
    const u = fetchMock.mock.calls[0]?.[0] as URL;
    expect(u.pathname).toBe("/gmail/v1/users/me/messages/m1");
    expect(u.searchParams.get("format")).toBe("full");
  });

  it("messages.get の 404 は null", async () => {
    const api = createGmailApi({ getAccessToken, fetch: fakeFetch(404, {}) });
    await expect(api.getMessage("gone")).resolves.toBeNull();
  });

  it("messages.get の 500 は GmailApiError", async () => {
    const api = createGmailApi({ getAccessToken, fetch: fakeFetch(500, {}) });
    await expect(api.getMessage("m1")).rejects.toMatchObject({ name: "GmailApiError", status: 500 });
  });

  it("getProfile はメールアドレス（小文字）と historyId を返す", async () => {
    const fetchMock = fakeFetch(200, { emailAddress: "Inbox@Example.com", messagesTotal: 1, threadsTotal: 1, historyId: "900" });
    const profile = await createGmailApi({ getAccessToken, fetch: fetchMock }).getProfile();
    expect(profile).toEqual({ emailAddress: "inbox@example.com", historyId: "900" });
    expect((fetchMock.mock.calls[0]?.[0] as URL).pathname).toBe("/gmail/v1/users/me/profile");
  });

  it("watch は受信トレイ（INBOX）だけを対象に POST し、有効期限を Date で返す", async () => {
    const fetchMock = fakeFetch(200, { historyId: "1000", expiration: "1795600000000" });
    const result = await createGmailApi({ getAccessToken, fetch: fetchMock }).watch("projects/example-project/topics/gmail-inbox");
    expect(result).toEqual({ historyId: "1000", expiration: new Date(1795600000000) });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect((url as URL).pathname).toBe("/gmail/v1/users/me/watch");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init?.body as string)).toEqual({
      topicName: "projects/example-project/topics/gmail-inbox",
      labelIds: ["INBOX"],
      labelFilterBehavior: "include",
    });
  });

  it("watch の失敗は status 付きの GmailApiError", async () => {
    const api = createGmailApi({ getAccessToken, fetch: fakeFetch(403, {}) });
    await expect(api.watch("projects/p/topics/t")).rejects.toMatchObject({ name: "GmailApiError", status: 403 });
  });

  it("応答の形式が違えば GmailApiError（502）", async () => {
    const api = createGmailApi({ getAccessToken, fetch: fakeFetch(200, { history: "x" }) });
    await expect(api.listHistory("1")).rejects.toMatchObject({ status: 502 });
  });
});
