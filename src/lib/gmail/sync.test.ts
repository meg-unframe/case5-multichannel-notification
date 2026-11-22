import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../log.js";
import type { EnqueueFn } from "../queue/enqueue.js";
import { GmailApiError, type GmailApi } from "./api.js";
import type { GmailStateStore } from "./state.js";
import { syncGmailHistory } from "./sync.js";
import type { GmailMessage, HistoryPage } from "./types.js";

const EMAIL = "inbox@example.com";
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");

function message(id: string, labelIds = ["INBOX", "UNREAD"]): GmailMessage {
  return {
    id,
    labelIds,
    internalDate: "1795000000000",
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "Subject", value: `件名 ${id}` },
        { name: "From", value: `お客様 <customer-${id}@example.com>` },
        { name: "Content-Type", value: "text/plain; charset=UTF-8" },
      ],
      body: { data: b64(`本文 ${id}`) },
    },
  };
}

function added(historyId: string, ...ids: string[]) {
  return { id: historyId, messagesAdded: ids.map((id) => ({ message: { id, labelIds: ["INBOX"] } })) };
}

function setup(options: { last: string | null; pages?: HistoryPage[]; messages?: Record<string, GmailMessage | null>; listError?: Error }) {
  let stored = options.last;
  const advance = vi.fn<GmailStateStore["advance"]>((_email, historyId) => {
    if (stored === null || BigInt(historyId) > BigInt(stored)) stored = historyId;
    return Promise.resolve(stored);
  });
  const state: GmailStateStore = { getLastHistoryId: () => Promise.resolve(stored), advance };
  const pages = [...(options.pages ?? [])];
  const listHistory = vi.fn<GmailApi["listHistory"]>(() =>
    options.listError ? Promise.reject(options.listError) : Promise.resolve(pages.shift() ?? {}),
  );
  const getMessage = vi.fn<GmailApi["getMessage"]>((id) =>
    Promise.resolve(options.messages?.[id] !== undefined ? options.messages[id] : message(id)),
  );
  const api: Pick<GmailApi, "listHistory" | "getMessage"> = { listHistory, getMessage };
  let n = 0;
  const enqueue = vi.fn<EnqueueFn>(() => Promise.resolve({ inquiryId: `inq-${++n}`, inserted: true }));
  const logger = vi.fn<Logger>();
  return { advance, listHistory, getMessage, enqueue, logger, deps: { state, api, enqueue, logger }, stored: () => stored };
}

describe("syncGmailHistory", () => {
  it("前回の位置がなければ、通知の historyId を基準として記録するだけ", async () => {
    const s = setup({ last: null });
    const result = await syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "500" }, s.deps);
    expect(result.status).toBe("baseline");
    expect(s.stored()).toBe("500");
    expect(s.listHistory).not.toHaveBeenCalled();
  });

  it("通知の historyId が前回の位置以下なら何もしない", async () => {
    const s = setup({ last: "500" });
    const result = await syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "500" }, s.deps);
    expect(result.status).toBe("up_to_date");
    expect(s.listHistory).not.toHaveBeenCalled();
  });

  it("追加されたメッセージを登録し、位置を進める", async () => {
    const s = setup({ last: "100", pages: [{ history: [added("101", "m1"), added("102", "m2")], historyId: "105" }] });
    const result = await syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "105" }, s.deps);

    expect(result).toMatchObject({ status: "synced", found: 2, inserted: 2, duplicates: 0, historyId: "105", insertedIds: ["inq-1", "inq-2"] });
    expect(s.listHistory).toHaveBeenCalledWith("100", undefined);
    expect(s.enqueue).toHaveBeenCalledWith({
      source: "gmail",
      externalId: "m1",
      subject: "件名 m1",
      sender: "customer-m1@example.com",
      body: "本文 m1",
      receivedAt: new Date(1795000000000),
    });
    expect(s.stored()).toBe("105");
  });

  it("ページをまたいで取得し、同じメッセージは1回だけ登録する", async () => {
    const s = setup({
      last: "100",
      pages: [
        { history: [added("101", "m1")], nextPageToken: "p2" },
        { history: [added("102", "m1", "m2")], historyId: "110" },
      ],
    });
    const result = await syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "110" }, s.deps);
    expect(s.listHistory).toHaveBeenNthCalledWith(2, "100", "p2");
    expect(result.found).toBe(2);
    expect(s.enqueue).toHaveBeenCalledTimes(2);
    expect(s.stored()).toBe("110");
  });

  it("受信トレイ以外（送信済み・迷惑メール）は登録しない", async () => {
    const s = setup({
      last: "100",
      pages: [
        {
          history: [
            { id: "101", messagesAdded: [{ message: { id: "sent", labelIds: ["SENT"] } }] },
            { id: "102", messagesAdded: [{ message: { id: "spam", labelIds: ["INBOX", "SPAM"] } }] },
            added("103", "ok"),
          ],
          historyId: "103",
        },
      ],
    });
    const result = await syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "103" }, s.deps);
    expect(result.found).toBe(1);
    expect(s.enqueue).toHaveBeenCalledTimes(1);
  });

  it("取得時点で受信トレイから外れていれば登録しない", async () => {
    const s = setup({ last: "100", pages: [{ history: [added("101", "m1")], historyId: "101" }], messages: { m1: message("m1", ["TRASH"]) } });
    const result = await syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "101" }, s.deps);
    expect(result.skippedNotInbox).toBe(1);
    expect(s.enqueue).not.toHaveBeenCalled();
    expect(s.stored()).toBe("101");
  });

  it("削除済みのメッセージは missing に数えて飛ばす", async () => {
    const s = setup({ last: "100", pages: [{ history: [added("101", "gone", "m2")], historyId: "101" }], messages: { gone: null } });
    const result = await syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "101" }, s.deps);
    expect(result.missing).toBe(1);
    expect(result.inserted).toBe(1);
  });

  it("重複は duplicates に数える", async () => {
    const s = setup({ last: "100", pages: [{ history: [added("101", "m1")], historyId: "101" }] });
    s.enqueue.mockResolvedValueOnce({ inquiryId: "inq-x", inserted: false });
    const result = await syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "101" }, s.deps);
    expect(result).toMatchObject({ inserted: 0, duplicates: 1, insertedIds: [] });
  });

  it("登録に失敗したら位置を進めずに例外を投げる（次回やり直す）", async () => {
    const s = setup({ last: "100", pages: [{ history: [added("101", "m1")], historyId: "101" }] });
    s.enqueue.mockRejectedValueOnce(new Error("db down"));
    await expect(syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "101" }, s.deps)).rejects.toThrow("db down");
    expect(s.advance).not.toHaveBeenCalled();
    expect(s.stored()).toBe("100");
  });

  it("メッセージの取得に失敗したら位置を進めずに例外を投げる", async () => {
    const s = setup({ last: "100", pages: [{ history: [added("101", "m1")], historyId: "101" }] });
    s.getMessage.mockRejectedValueOnce(new GmailApiError(503, "unavailable"));
    await expect(syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "101" }, s.deps)).rejects.toBeInstanceOf(GmailApiError);
    expect(s.stored()).toBe("100");
  });

  it("履歴が古すぎる（404）場合は、位置を通知の historyId に合わせ直す", async () => {
    const s = setup({ last: "100", listError: new GmailApiError(404, "not found") });
    const result = await syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "900" }, s.deps);
    expect(result.status).toBe("history_reset");
    expect(s.stored()).toBe("900");
    expect(s.logger).toHaveBeenCalledWith("warn", "gmail_sync_history_reset", { from: "100", to: "900" });
  });

  it("404 以外の取得エラーはそのまま投げる", async () => {
    const s = setup({ last: "100", listError: new GmailApiError(500, "server") });
    await expect(syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "900" }, s.deps)).rejects.toMatchObject({ status: 500 });
  });

  it("上限件数を超える場合は途中まで登録し、そこまでの位置に進める（残りは次回）", async () => {
    const s = setup({
      last: "100",
      pages: [{ history: [added("101", "m1"), added("102", "m2"), added("103", "m3")], historyId: "103" }],
    });
    const result = await syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "103" }, { ...s.deps, maxMessages: 2 });
    expect(result).toMatchObject({ found: 2, capped: true, historyId: "102" });
    expect(s.stored()).toBe("102");
  });

  it("通知の historyId がなくても前回の位置から取り込める（毎分の取りこぼし確認用）", async () => {
    const s = setup({ last: "100", pages: [{ history: [added("101", "m1")], historyId: "101" }] });
    const result = await syncGmailHistory({ emailAddress: EMAIL }, s.deps);
    expect(result).toMatchObject({ status: "synced", inserted: 1 });
  });

  it("ログに件名・本文・送信者を出さない", async () => {
    const s = setup({ last: "100", pages: [{ history: [added("101", "m1")], historyId: "101" }] });
    await syncGmailHistory({ emailAddress: EMAIL, notifiedHistoryId: "101" }, s.deps);
    const logged = JSON.stringify(s.logger.mock.calls);
    expect(logged).not.toContain("件名");
    expect(logged).not.toContain("本文");
    expect(logged).not.toContain("customer-m1@example.com");
  });
});
