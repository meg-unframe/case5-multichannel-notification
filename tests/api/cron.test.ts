import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as dailyGet } from "../../api/cron/daily.js";
import { POST as tickPost } from "../../api/cron/tick.js";

/**
 * Vercel の入り口（api/cron/*.ts）の配線の確認。
 * どのケースも認証・環境変数の段階で止まるため、外部（Supabase・Google・Slack・LINE・Claude）には通信しない。
 */

const processingEnv = {
  SUPABASE_URL: "https://example-project.supabase.co",
  SUPABASE_SECRET_KEY: "test-supabase-secret",
  ANTHROPIC_API_KEY: "test-anthropic-key",
  SLACK_BOT_TOKEN: "xoxb-test",
  SLACK_CHANNEL_RENTAL: "C0000000001",
  SLACK_CHANNEL_SALE: "C0000000002",
  SLACK_CHANNEL_VIEWING: "C0000000003",
  SLACK_CHANNEL_COMPLAINT: "C0000000004",
  SLACK_CHANNEL_ALERT: "C0000000005",
  LINE_CHANNEL_ACCESS_TOKEN: "test-line-token",
  LINE_MANAGER_USER_ID: `U${"0123456789abcdef".repeat(2)}`,
  CRON_TICK_SECRET: "t".repeat(40),
  CRON_SECRET: "c".repeat(40),
  GMAIL_PUBSUB_TOPIC: "projects/example-project/topics/gmail-inbox",
  GOOGLE_CLIENT_ID: "test-client-id",
  GOOGLE_CLIENT_SECRET: "test-client-secret",
  GOOGLE_REFRESH_TOKEN: "test-refresh-token",
};

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network is not allowed in this test"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

function stubEnv(values: Record<string, string>) {
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
}

describe("POST /api/cron/tick", () => {
  it("環境変数が足りなければ 500（値は返さない）", async () => {
    stubEnv({ ...processingEnv, CRON_TICK_SECRET: "" });
    const response = await tickPost(new Request("https://example.com", { method: "POST", headers: { authorization: "Bearer x" } }));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "server_misconfigured" });
  });

  it("秘密トークンが違えば 401", async () => {
    stubEnv(processingEnv);
    const response = await tickPost(new Request("https://example.com", { method: "POST", headers: { authorization: "Bearer wrong" } }));
    expect(response.status).toBe(401);
  });
});

describe("GET /api/cron/daily", () => {
  it("環境変数が足りなければ 500", async () => {
    stubEnv({ ...processingEnv, GMAIL_PUBSUB_TOPIC: "" });
    expect((await dailyGet(new Request("https://example.com", { headers: { authorization: "Bearer x" } }))).status).toBe(500);
  });

  it("秘密トークンが違えば 401", async () => {
    stubEnv(processingEnv);
    expect((await dailyGet(new Request("https://example.com", { headers: { authorization: "Bearer wrong" } }))).status).toBe(401);
  });
});

describe("vercel.json", () => {
  it("daily の Cron を1日1回（Hobby プランの上限）で設定している", async () => {
    const { readFile } = await import("node:fs/promises");
    const config = JSON.parse(await readFile(new URL("../../vercel.json", import.meta.url), "utf8")) as {
      crons?: { path: string; schedule: string }[];
    };
    expect(config.crons).toEqual([{ path: "/api/cron/daily", schedule: "0 18 * * *" }]);
  });
});
