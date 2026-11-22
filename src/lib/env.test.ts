import { describe, expect, it } from "vitest";
import { EnvError, claudeEnvSchema, envSchema, parseEnv, parseEnvWith } from "./env.js";

// すべて架空のテスト値（実在のキーではない）
const validEnv = {
  ANTHROPIC_API_KEY: "test-anthropic-key",
  SUPABASE_URL: "https://example-project.supabase.co",
  SUPABASE_SECRET_KEY: "test-supabase-secret",
  CRON_TICK_SECRET: "t".repeat(32),
  CRON_SECRET: "c".repeat(40),
  LINE_CHANNEL_SECRET: "test-line-secret",
  LINE_CHANNEL_ACCESS_TOKEN: "test-line-token",
  LINE_MANAGER_USER_ID: `U${"0123456789abcdef".repeat(2)}`,
  SLACK_BOT_TOKEN: "xoxb-test-token",
  SLACK_CHANNEL_RENTAL: "C0000000001",
  SLACK_CHANNEL_SALE: "C0000000002",
  SLACK_CHANNEL_VIEWING: "C0000000003",
  SLACK_CHANNEL_COMPLAINT: "C0000000004",
  SLACK_CHANNEL_ALERT: "G0000000005",
  GMAIL_PUBSUB_TOPIC: "projects/example-project/topics/gmail-inbox",
  GMAIL_PUBSUB_AUDIENCE: "https://example.vercel.app/api/webhooks/gmail",
  GMAIL_PUBSUB_SERVICE_ACCOUNT: "pubsub-push@example-project.iam.gserviceaccount.com",
  GOOGLE_CLIENT_ID: "test-client-id",
  GOOGLE_CLIENT_SECRET: "test-client-secret",
  GOOGLE_REFRESH_TOKEN: "test-refresh-token",
} as const;

function captureEnvError(source: Record<string, string | undefined>): EnvError {
  try {
    parseEnv(source);
  } catch (error) {
    if (error instanceof EnvError) return error;
    throw error;
  }
  throw new Error("EnvError が発生しませんでした");
}

describe("parseEnv", () => {
  it("正しい値をすべて読み込める", () => {
    const env = parseEnv(validEnv);
    expect(env.SUPABASE_URL).toBe(validEnv.SUPABASE_URL);
    expect(env.SLACK_CHANNEL_COMPLAINT).toBe("C0000000004");
  });

  it("CLAUDE_MODEL が未設定なら claude-opus-5-5 を使う", () => {
    expect(parseEnv(validEnv).CLAUDE_MODEL).toBe("claude-opus-5-5");
  });

  it("CLAUDE_MODEL を指定すればその値を使う", () => {
    expect(parseEnv({ ...validEnv, CLAUDE_MODEL: "claude-haiku-5-5" }).CLAUDE_MODEL).toBe(
      "claude-haiku-5-5",
    );
  });

  it("前後の空白を取り除く", () => {
    expect(parseEnv({ ...validEnv, SLACK_CHANNEL_RENTAL: "  C0000000001\n" }).SLACK_CHANNEL_RENTAL).toBe(
      "C0000000001",
    );
  });

  it("スキーマにない変数は結果に含めない", () => {
    const env = parseEnv({ ...validEnv, UNRELATED_SECRET: "should-not-appear" });
    expect(Object.keys(env)).not.toContain("UNRELATED_SECRET");
  });

  it("未設定の変数を名前順にすべて報告する", () => {
    const error = captureEnvError({ ...validEnv, ANTHROPIC_API_KEY: undefined, SUPABASE_URL: undefined });
    expect(error.problems).toEqual([
      { name: "ANTHROPIC_API_KEY", reason: "missing" },
      { name: "SUPABASE_URL", reason: "missing" },
    ]);
  });

  it("空文字や空白だけの値は未設定として扱う", () => {
    const error = captureEnvError({ ...validEnv, LINE_CHANNEL_SECRET: "", SLACK_BOT_TOKEN: "   " });
    expect(error.problems).toEqual([
      { name: "LINE_CHANNEL_SECRET", reason: "missing" },
      { name: "SLACK_BOT_TOKEN", reason: "missing" },
    ]);
  });

  it.each([
    ["SUPABASE_URL", "http://example-project.supabase.co"],
    ["CRON_TICK_SECRET", "too-short"],
    ["LINE_MANAGER_USER_ID", "U123"],
    ["SLACK_BOT_TOKEN", "xoxp-user-token"],
    ["SLACK_CHANNEL_SALE", "#sales"],
    ["GMAIL_PUBSUB_TOPIC", "gmail-inbox"],
    ["GMAIL_PUBSUB_SERVICE_ACCOUNT", "not-an-email"],
  ])("%s の形式が不正なら invalid として報告する", (name, value) => {
    const error = captureEnvError({ ...validEnv, [name]: value });
    expect(error.problems).toEqual([{ name, reason: "invalid" }]);
  });

  it("エラーメッセージに変数の値を含めない", () => {
    const secretLike = "sk-should-never-be-printed-0123456789";
    const error = captureEnvError({
      ...validEnv,
      CRON_SECRET: "short-secret-value",
      LINE_MANAGER_USER_ID: secretLike,
    });
    expect(error.message).toContain("CRON_SECRET（形式が不正）");
    expect(error.message).toContain("LINE_MANAGER_USER_ID（形式が不正）");
    expect(error.message).not.toContain("short-secret-value");
    expect(error.message).not.toContain(secretLike);
  });

  it("SUPABASE_URL はローカル開発（localhost / 127.0.0.1）に限って http も認める", () => {
    expect(parseEnv({ ...validEnv, SUPABASE_URL: "http://127.0.0.1:54321" }).SUPABASE_URL).toBe("http://127.0.0.1:54321");
    expect(parseEnv({ ...validEnv, SUPABASE_URL: "http://localhost:54321" }).SUPABASE_URL).toBe("http://localhost:54321");
    expect(() => parseEnv({ ...validEnv, SUPABASE_URL: "http://192.168.0.10:54321" })).toThrow(EnvError);
    expect(() => parseEnv({ ...validEnv, SUPABASE_URL: "http://localhost.example.com" })).toThrow(EnvError);
  });

  it("Claude の変数だけなら、ほかの変数がなくても読み込める", () => {
    const env = parseEnvWith(claudeEnvSchema, { ANTHROPIC_API_KEY: "test-anthropic-key" });
    expect(env).toEqual({ ANTHROPIC_API_KEY: "test-anthropic-key", CLAUDE_MODEL: "claude-opus-5-5" });
  });

  it("Claude の変数が足りなければ、その変数だけを報告する", () => {
    try {
      parseEnvWith(claudeEnvSchema, { ...validEnv, ANTHROPIC_API_KEY: "" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(EnvError);
      expect((error as EnvError).problems).toEqual([{ name: "ANTHROPIC_API_KEY", reason: "missing" }]);
    }
  });

  it(".env.example と同じ変数名をスキーマが持っている", async () => {
    const { readFile } = await import("node:fs/promises");
    const text = await readFile(new URL("../../.env.example", import.meta.url), "utf8");
    const names = text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"))
      .map((line) => line.split("=")[0])
      .sort();
    expect(names).toEqual(Object.keys(envSchema.shape).sort());
  });
});
