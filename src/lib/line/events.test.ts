import { describe, expect, it } from "vitest";
import { extractLineInquiries } from "./events.js";

// 架空のイベント（LINE Messaging API の Webhook の形式）
const textEvent = (id: string, text: string, extra: Record<string, unknown> = {}) => ({
  type: "message",
  mode: "active",
  timestamp: 1795000000000,
  webhookEventId: `01H-${id}`,
  deliveryContext: { isRedelivery: false },
  source: { type: "user", userId: "U0123456789abcdef0123456789abcdef" },
  replyToken: "reply-token",
  message: { type: "text", id, quoteToken: "q", text },
  ...extra,
});

describe("extractLineInquiries", () => {
  it("テキストメッセージを問い合わせにする", () => {
    const result = extractLineInquiries({ destination: "Ubot", events: [textEvent("m-1", "空室はありますか")] });
    expect(result?.inquiries).toEqual([
      {
        source: "line",
        externalId: "m-1",
        body: "空室はありますか",
        receivedAt: new Date(1795000000000),
        sender: "U0123456789abcdef0123456789abcdef",
        subject: null,
      },
    ]);
  });

  it("Webhook URL の検証（events が空）は0件", () => {
    const result = extractLineInquiries({ destination: "Ubot", events: [] });
    expect(result?.inquiries).toEqual([]);
  });

  it("スタンプ・画像は登録せず、件数だけ数える", () => {
    const result = extractLineInquiries({
      events: [
        { ...textEvent("m-2", ""), message: { type: "sticker", id: "m-2", packageId: "1", stickerId: "1" } },
        { ...textEvent("m-3", ""), message: { type: "image", id: "m-3" } },
      ],
    });
    expect(result?.inquiries).toEqual([]);
    expect(result?.skipped.non_text_message).toBe(2);
  });

  it("メッセージ以外のイベント（友だち追加など）は登録しない", () => {
    const result = extractLineInquiries({
      events: [{ type: "follow", timestamp: 1795000000000, source: { type: "user", userId: "U1" } }],
    });
    expect(result?.inquiries).toEqual([]);
    expect(result?.skipped.not_message).toBe(1);
  });

  it("standby モードのイベントは登録しない", () => {
    const result = extractLineInquiries({ events: [textEvent("m-4", "こんにちは", { mode: "standby" })] });
    expect(result?.inquiries).toEqual([]);
    expect(result?.skipped.standby).toBe(1);
  });

  it("空白だけのテキストは登録しない", () => {
    const result = extractLineInquiries({ events: [textEvent("m-5", "  \n ")] });
    expect(result?.skipped.empty_text).toBe(1);
  });

  it("再送（isRedelivery）も登録対象にし、件数を数える（重複はデータベースで弾く）", () => {
    const result = extractLineInquiries({
      events: [textEvent("m-6", "再送です", { deliveryContext: { isRedelivery: true } })],
    });
    expect(result?.inquiries).toHaveLength(1);
    expect(result?.redeliveries).toBe(1);
  });

  it("形式のおかしいイベントは飛ばし、ほかは処理する", () => {
    const result = extractLineInquiries({ events: [{ type: "message" }, "x", textEvent("m-7", "正常")] });
    expect(result?.inquiries.map((i) => i.externalId)).toEqual(["m-7"]);
    expect(result?.skipped.invalid_event).toBe(2);
  });

  it("userId がなければ sender は null", () => {
    const result = extractLineInquiries({ events: [textEvent("m-8", "グループから", { source: { type: "group", groupId: "C1" } })] });
    expect(result?.inquiries[0]?.sender).toBeNull();
  });

  it("payload 全体の形式が違えば null", () => {
    expect(extractLineInquiries(undefined)).toBeNull();
    expect(extractLineInquiries({ events: "x" })).toBeNull();
    expect(extractLineInquiries([])).toBeNull();
  });
});
