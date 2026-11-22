import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../log.js";
import { dispatchNotifications, type DispatchDeps } from "./dispatch.js";
import type { LinePushClient } from "./line.js";
import type { SlackClient } from "./slack.js";
import type { NotificationStore } from "./store.js";
import type { NotificationChannel, NotifyClassification, NotifyInquiry, SendResult } from "./types.js";

const inquiry: NotifyInquiry = {
  id: "11111111-2222-4333-8444-555555555555",
  source: "line",
  subject: null,
  body: "上の階の騒音がひどいです",
  sender: "U0123456789abcdef0123456789abcdef",
  receivedAt: new Date("2026-11-21T01:00:00Z"),
};

const cls = (category: NotifyClassification["category"], needsReview = false): NotifyClassification => ({
  category,
  confidence: needsReview ? 0.5 : 0.95,
  reason: "理由",
  needsReview,
});

const channels = { rental: "CRENTAL001", sale: "CSALE00001", viewing: "CVIEWING01", complaint: "CCOMPLAIN1" };

function setup(options: { alreadySent?: NotificationChannel[]; slack?: SendResult[]; line?: SendResult } = {}) {
  const calls: string[] = [];
  const begin = vi.fn<NotificationStore["begin"]>((_id, channel) => {
    calls.push(`begin:${channel}`);
    return Promise.resolve(!(options.alreadySent ?? []).includes(channel));
  });
  const finish = vi.fn<NotificationStore["finish"]>((_id, channel, outcome) => {
    calls.push(`finish:${channel}:${outcome.ok ? "ok" : "ng"}`);
    return Promise.resolve();
  });
  const slackResults = [...(options.slack ?? [])];
  const postMessage = vi.fn<SlackClient["postMessage"]>((channel) => {
    calls.push(`slack:${channel}`);
    return Promise.resolve(slackResults.shift() ?? { ok: true, externalRef: "ts-1" });
  });
  const pushText = vi.fn<LinePushClient["pushText"]>(() => {
    calls.push("line");
    return Promise.resolve(options.line ?? { ok: true, externalRef: "line-1" });
  });
  const logger = vi.fn<Logger>();
  const deps: DispatchDeps = {
    store: { begin, finish },
    slack: { postMessage },
    line: { pushText },
    slackChannels: channels,
    slackAlertChannel: "CALERT0001",
    lineManagerUserId: "Umanager0000000000000000000000000",
    logger,
  };
  return { deps, calls, begin, finish, postMessage, pushText, logger };
}

describe("dispatchNotifications", () => {
  it("クレームは LINE を先に送り、続いて Slack のクレーム用チャンネルへ", async () => {
    const s = setup();
    const result = await dispatchNotifications(inquiry, cls("complaint"), s.deps);

    expect(s.calls).toEqual(["begin:line_manager", "line", "finish:line_manager:ok", "begin:slack", "slack:CCOMPLAIN1", "finish:slack:ok"]);
    expect(result).toEqual({
      allSent: true,
      retryable: false,
      outcomes: [
        { channel: "line_manager", status: "sent", externalRef: "line-1" },
        { channel: "slack", status: "sent", externalRef: "ts-1" },
      ],
    });
  });

  it("LINE には責任者のユーザーID・問い合わせIDの再送防止キーで送る", async () => {
    const s = setup();
    await dispatchNotifications(inquiry, cls("complaint"), s.deps);
    expect(s.pushText).toHaveBeenCalledWith({
      to: "Umanager0000000000000000000000000",
      text: expect.stringContaining("【緊急】") as string,
      retryKey: inquiry.id,
    });
  });

  it.each([
    ["rental", "CRENTAL001"],
    ["sale", "CSALE00001"],
    ["viewing", "CVIEWING01"],
  ] as const)("%s は Slack の対応チャンネルにだけ送る（LINE は送らない）", async (category, channel) => {
    const s = setup();
    const result = await dispatchNotifications(inquiry, cls(category), s.deps);
    expect(s.pushText).not.toHaveBeenCalled();
    expect(s.postMessage).toHaveBeenCalledTimes(1);
    expect(s.postMessage.mock.calls[0]?.[0]).toBe(channel);
    expect(result.allSent).toBe(true);
  });

  it("確信度が低ければ、警告用チャンネルにも「要確認」を送る", async () => {
    const s = setup();
    const result = await dispatchNotifications(inquiry, cls("viewing", true), s.deps);
    expect(s.postMessage.mock.calls.map((c) => c[0])).toEqual(["CVIEWING01", "CALERT0001"]);
    expect(result.outcomes.map((o) => o.channel)).toEqual(["slack", "slack_review"]);
    expect(JSON.stringify(s.postMessage.mock.calls[1]?.[1])).toContain("【要確認】");
  });

  it("送信済みの通知先には送らない", async () => {
    const s = setup({ alreadySent: ["line_manager"] });
    const result = await dispatchNotifications(inquiry, cls("complaint"), s.deps);
    expect(s.pushText).not.toHaveBeenCalled();
    expect(result.outcomes[0]).toEqual({ channel: "line_manager", status: "already_sent" });
    expect(result.allSent).toBe(true);
  });

  it("LINE が失敗しても Slack には送り、失敗を記録して返す", async () => {
    const s = setup({ line: { ok: false, retryable: true, error: "http_500" } });
    const result = await dispatchNotifications(inquiry, cls("complaint"), s.deps);
    expect(s.postMessage).toHaveBeenCalledTimes(1);
    expect(s.calls).toContain("finish:line_manager:ng");
    expect(result).toMatchObject({ allSent: false, retryable: true });
    expect(result.outcomes[0]).toEqual({ channel: "line_manager", status: "failed", retryable: true, error: "http_500" });
    expect(s.logger).toHaveBeenCalledWith("warn", "notification_send_failed", expect.objectContaining({ channel: "line_manager", error: "http_500" }));
  });

  it("再試行できない失敗だけなら retryable は false", async () => {
    const s = setup({ slack: [{ ok: false, retryable: false, error: "channel_not_found" }] });
    const result = await dispatchNotifications(inquiry, cls("rental"), s.deps);
    expect(result).toMatchObject({ allSent: false, retryable: false });
  });

  it("送信後の記録に失敗しても、送信済みとして扱いログに残す", async () => {
    const s = setup();
    s.finish.mockRejectedValueOnce(new Error("db down"));
    const result = await dispatchNotifications(inquiry, cls("rental"), s.deps);
    expect(result.allSent).toBe(true);
    expect(s.logger).toHaveBeenCalledWith("error", "notification_finish_failed", expect.objectContaining({ channel: "slack" }));
  });

  it("送信前の記録（begin）に失敗したら例外を投げ、何も送らない", async () => {
    const s = setup();
    s.begin.mockRejectedValueOnce(new Error("db down"));
    await expect(dispatchNotifications(inquiry, cls("complaint"), s.deps)).rejects.toThrow("db down");
    expect(s.pushText).not.toHaveBeenCalled();
    expect(s.postMessage).not.toHaveBeenCalled();
  });

  it("ログに本文と送信者を出さない", async () => {
    const s = setup({ slack: [{ ok: false, retryable: true, error: "internal_error" }] });
    await dispatchNotifications(inquiry, cls("rental"), s.deps);
    const logged = JSON.stringify(s.logger.mock.calls);
    expect(logged).not.toContain("騒音");
    expect(logged).not.toContain(inquiry.sender);
  });
});
