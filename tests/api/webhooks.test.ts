import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as gmailPost } from "../../api/webhooks/gmail.js";
import { POST as linePost } from "../../api/webhooks/line.js";

/**
 * Vercel の入り口（api/webhooks/*.ts）の配線の確認。
 * どのケースも、署名・認証・環境変数の段階で止まるため、外部（Supabase・Google）には通信しない。
 */

const fakeEnv = {
  SUPABASE_URL: "https://example-project.supabase.co",
  SUPABASE_SECRET_KEY: "test-supabase-secret",
  LINE_CHANNEL_SECRET: "test-line-secret",
  GMAIL_PUBSUB_AUDIENCE: "https://example.vercel.app/api/webhooks/gmail",
  GMAIL_PUBSUB_SERVICE_ACCOUNT: "pubsub-push@example-project.iam.gserviceaccount.com",
  GOOGLE_CLIENT_ID: "test-client-id",
  GOOGLE_CLIENT_SECRET: "test-client-secret",
  GOOGLE_REFRESH_TOKEN: "test-refresh-token",
};

const post = (body: string, headers: Record<string, string> = {}) =>
  new Request("https://example.com", { method: "POST", body, headers: { "content-type": "application/json", ...headers } });

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  // 万一の外部通信を検出する
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is not allowed in this test"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

function stubEnv(values: Record<string, string>) {
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
}

describe("POST /api/webhooks/line", () => {
  it("環境変数が足りなければ 500（値は返さない）", async () => {
    stubEnv({ ...fakeEnv, LINE_CHANNEL_SECRET: "" });
    const response = await linePost(post("{}"));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "server_misconfigured" });
  });

  it("署名が不正なら 401", async () => {
    stubEnv(fakeEnv);
    const response = await linePost(post('{"events":[]}', { "x-line-signature": "invalid" }));
    expect(response.status).toBe(401);
  });
});

describe("POST /api/webhooks/gmail", () => {
  it("環境変数が足りなければ 500", async () => {
    stubEnv({ ...fakeEnv, GMAIL_PUBSUB_AUDIENCE: "" });
    const response = await gmailPost(post("{}"));
    expect(response.status).toBe(500);
  });

  it("Authorization ヘッダーがなければ 401", async () => {
    stubEnv(fakeEnv);
    const response = await gmailPost(post('{"message":{"data":"e30="}}'));
    expect(response.status).toBe(401);
  });
});
