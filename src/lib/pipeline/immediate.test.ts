import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../log.js";
import { createImmediateProcessor } from "./immediate.js";

describe("createImmediateProcessor", () => {
  it("分類・通知の変数がそろっていなければ undefined（毎分の tick に任せる）", () => {
    const logger = vi.fn<Logger>();
    expect(createImmediateProcessor({ SUPABASE_URL: "https://example-project.supabase.co" }, logger)).toBeUndefined();
    expect(logger).toHaveBeenCalledWith("warn", "immediate_processing_disabled", { error: "EnvError" });
  });

  it("変数がそろっていれば処理を作る（作るだけで外部には接続しない）", () => {
    const processor = createImmediateProcessor(
      {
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
      },
      vi.fn<Logger>(),
    );
    expect(typeof processor).toBe("function");
  });
});
