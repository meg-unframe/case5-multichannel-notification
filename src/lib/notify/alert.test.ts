import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../log.js";
import { sendAlert } from "./alert.js";
import { buildSlackAlertMessage, type AlertDetails } from "./format.js";
import type { SlackClient } from "./slack.js";
import type { NotificationStore } from "./store.js";
import type { NotifyInquiry } from "./types.js";

const inquiry: NotifyInquiry = {
  id: "11111111-2222-4333-8444-555555555555",
  source: "gmail",
  subject: "<!channel> 件名",
  body: "給湯器が壊れました",
  sender: "tenant@example.com",
  receivedAt: new Date("2026-11-21T01:00:00Z"),
};
const details = (kind: AlertDetails["kind"], category: AlertDetails["category"] = "complaint"): AlertDetails => ({
  kind,
  category,
  attempts: 3,
  lastError: "line_manager:http_500",
  now: new Date("2026-11-21T01:04:30Z"),
});

describe("buildSlackAlertMessage", () => {
  it.each([
    ["overdue", "3分を過ぎても通知できていない"],
    ["dead", "通知をあきらめた"],
    ["unclassifiable", "自動で分類できなかった"],
  ] as const)("%s の見出し", (kind, title) => {
    expect(buildSlackAlertMessage(inquiry, details(kind)).text).toContain(title);
  });

  it("経過時間・試行回数・最後のエラー・本文・ID を載せる", () => {
    const text = JSON.stringify(buildSlackAlertMessage(inquiry, details("overdue")));
    for (const expected of ["受信から4分", "3回", "line_manager:http_500", "給湯器が壊れました", inquiry.id]) {
      expect(text).toContain(expected);
    }
  });

  it("未分類なら「クレームの可能性あり」と書く", () => {
    expect(buildSlackAlertMessage(inquiry, details("overdue", null)).text).toContain("未分類（クレームの可能性あり）");
  });

  it("お客様の文字列のメンションを無効にする", () => {
    expect(JSON.stringify(buildSlackAlertMessage(inquiry, details("dead")))).not.toContain("<!channel>");
  });
});

describe("sendAlert", () => {
  function setup(options: { already?: boolean; result?: Awaited<ReturnType<SlackClient["postMessage"]>> } = {}) {
    const begin = vi.fn<NotificationStore["begin"]>(() => Promise.resolve(!options.already));
    const finish = vi.fn<NotificationStore["finish"]>(() => Promise.resolve());
    const postMessage = vi.fn<SlackClient["postMessage"]>(() => Promise.resolve(options.result ?? { ok: true, externalRef: "ts" }));
    const logger = vi.fn<Logger>();
    return { begin, finish, postMessage, logger, deps: { store: { begin, finish }, slack: { postMessage }, alertChannel: "CALERT0001", logger } };
  }

  it("警告用チャンネルに送り、slack_alert として記録する", async () => {
    const s = setup();
    await expect(sendAlert(inquiry, details("overdue"), s.deps)).resolves.toBe("sent");
    expect(s.begin).toHaveBeenCalledWith(inquiry.id, "slack_alert");
    expect(s.postMessage.mock.calls[0]?.[0]).toBe("CALERT0001");
    expect(s.finish).toHaveBeenCalledWith(inquiry.id, "slack_alert", { ok: true, externalRef: "ts" });
  });

  it("1件につき1回だけ（送信済みなら送らない）", async () => {
    const s = setup({ already: true });
    await expect(sendAlert(inquiry, details("dead"), s.deps)).resolves.toBe("already_sent");
    expect(s.postMessage).not.toHaveBeenCalled();
  });

  it("送信に失敗したら failed を記録する（次回また送る）", async () => {
    const s = setup({ result: { ok: false, retryable: true, error: "internal_error" } });
    await expect(sendAlert(inquiry, details("overdue"), s.deps)).resolves.toBe("failed");
    expect(s.finish).toHaveBeenCalledWith(inquiry.id, "slack_alert", { ok: false, error: "internal_error" });
    expect(s.logger).toHaveBeenCalledWith("error", "alert_send_failed", expect.objectContaining({ kind: "overdue" }));
  });
});
