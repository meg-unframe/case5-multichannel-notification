/**
 * 通しテストの安全装置（setup.ts）が、外部への通信を止めることの確認。
 * どの宛先にも実際には届かない（fetch を呼ぶ前に止まる）。
 */
import { describe, expect, it } from "vitest";
import { LOCAL_API_URL } from "./helpers.js";

describe("通しテストの安全装置", () => {
  it.each([
    "https://api.anthropic.com/v1/messages",
    "https://slack.com/api/chat.postMessage",
    "https://api.line.me/v2/bot/message/push",
    "https://gmail.googleapis.com/gmail/v1/users/me/profile",
    "https://example-project.supabase.co/rest/v1/",
  ])("%s への通信は止める", async (url) => {
    await expect(fetch(url, { method: "POST", body: "{}" })).rejects.toThrow(/安全装置/);
  });

  it("ローカルの Supabase には通信できる", async () => {
    const response = await fetch(`${LOCAL_API_URL}/rest/v1/`);
    expect(response.status).toBeLessThan(500);
  });
});
