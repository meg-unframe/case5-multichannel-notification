import { describe, expect, it } from "vitest";
import {
  buildLineEmergencyText,
  buildSlackInquiryMessage,
  buildSlackReviewMessage,
  escapeSlack,
  excerpt,
  formatJst,
  LINE_TEXT_MAX_UTF16,
  SLACK_BODY_EXCERPT_CHARS,
} from "./format.js";
import type { NotifyClassification, NotifyInquiry } from "./types.js";

const inquiry: NotifyInquiry = {
  id: "11111111-2222-4333-8444-555555555555",
  source: "gmail",
  subject: "給湯器の故障について",
  body: "昨日から給湯器が故障してお湯が出ません。至急修理をお願いします。",
  sender: "angry.tenant17@example.com",
  receivedAt: new Date("2026-11-21T01:02:03Z"), // 日本時間 10:02
};
const complaint: NotifyClassification = { category: "complaint", confidence: 0.95, reason: "設備の故障への苦情のため", needsReview: false };

const allText = (value: unknown) => JSON.stringify(value);

describe("escapeSlack", () => {
  it("& < > を文字参照に置き換える", () => {
    expect(escapeSlack("A&B <!channel> <@U123> >")).toBe("A&amp;B &lt;!channel&gt; &lt;@U123&gt; &gt;");
  });
});

describe("excerpt", () => {
  it("上限以内ならそのまま、超えたら「…」を付ける", () => {
    expect(excerpt("あいう", 3)).toBe("あいう");
    expect(excerpt("あいうえ", 3)).toBe("あいう…");
  });
  it("絵文字を途中で切らない", () => {
    expect(excerpt("🏠🏠🏠", 2)).toBe("🏠🏠…");
  });
});

describe("formatJst", () => {
  it("日本時間で表示する", () => {
    expect(formatJst(new Date("2026-11-21T15:30:00Z"))).toBe("2026/11/22 00:30（日本時間）");
  });
});

describe("buildSlackInquiryMessage", () => {
  it("分類・経路・受信時刻・確信度・件名・本文・理由・送信者・ID を載せる", () => {
    const message = buildSlackInquiryMessage(inquiry, complaint);
    const text = allText(message);
    expect(message.text).toBe("【クレーム】新しい問い合わせ（メール） 2026/11/21 10:02（日本時間）");
    for (const expected of ["クレーム", "メール", "10:02", "0.95", "給湯器の故障について", "お湯が出ません", "設備の故障への苦情のため", "angry.tenant17@example.com", inquiry.id]) {
      expect(text).toContain(expected);
    }
  });

  it("分類ごとに見出しが変わる", () => {
    const message = buildSlackInquiryMessage({ ...inquiry, source: "line", subject: null }, { ...complaint, category: "viewing" });
    expect(message.text).toContain("【内見】新しい問い合わせ（LINE）");
    expect(allText(message)).not.toContain("*件名*");
  });

  it("本文は先頭300文字まで", () => {
    const message = buildSlackInquiryMessage({ ...inquiry, body: "あ".repeat(SLACK_BODY_EXCERPT_CHARS + 50) }, complaint);
    const text = allText(message);
    expect(text).toContain(`${"あ".repeat(SLACK_BODY_EXCERPT_CHARS)}…`);
    expect(text).not.toContain("あ".repeat(SLACK_BODY_EXCERPT_CHARS + 1));
  });

  it("本文・件名・送信者の <!channel> やメンションを無効にする", () => {
    const message = buildSlackInquiryMessage(
      { ...inquiry, subject: "<!here> 件名", body: "<!channel> 全員見て <@U999>", sender: "<!everyone>" },
      complaint,
    );
    const text = allText(message);
    expect(text).not.toMatch(/<!(channel|here|everyone)>/);
    expect(text).not.toContain("<@U999>");
    expect(text).toContain("&lt;!channel&gt;");
  });

  it("Slack の上限（ヘッダー150文字・セクション3000文字）を守る", () => {
    const message = buildSlackInquiryMessage({ ...inquiry, subject: "件".repeat(500), body: "本".repeat(5000) }, complaint);
    for (const block of message.blocks) {
      const t = (block.text as { text?: string } | undefined)?.text;
      if (block.type === "header") expect([...(t ?? "")].length).toBeLessThanOrEqual(150);
      if (block.type === "section" && t) expect([...t].length).toBeLessThanOrEqual(3000);
    }
    expect(message.blocks.length).toBeLessThanOrEqual(50);
  });

  it("送信者がなければ「不明」", () => {
    expect(allText(buildSlackInquiryMessage({ ...inquiry, sender: null }, complaint))).toContain("送信者: 不明");
  });
});

describe("buildSlackReviewMessage", () => {
  it("要確認であること・分類・確信度を載せる", () => {
    const message = buildSlackReviewMessage(inquiry, { category: "viewing", confidence: 0.55, reason: "内見の可能性", needsReview: true });
    expect(message.text).toContain("【要確認】");
    expect(message.text).toContain("内見・0.55");
    expect(allText(message)).toContain("担当者が内容を確認");
  });
});

describe("buildLineEmergencyText", () => {
  it("分類・受信時刻・経路・本文の先頭100文字を載せる", () => {
    const text = buildLineEmergencyText(inquiry);
    expect(text).toContain("【緊急】クレーム");
    expect(text).toContain("2026/11/21 10:02（日本時間）");
    expect(text).toContain("経路: メール");
    expect(text).toContain("お湯が出ません");
    expect(text).toContain("Slack のクレーム用チャンネル");
  });

  it("送信者・件名は載せない（個人の端末に届くため）", () => {
    const text = buildLineEmergencyText(inquiry);
    expect(text).not.toContain("angry.tenant17@example.com");
    expect(text).not.toContain("給湯器の故障について");
  });

  it("本文は先頭100文字まで", () => {
    const text = buildLineEmergencyText({ ...inquiry, body: "苦".repeat(150) });
    expect(text).toContain(`${"苦".repeat(100)}…`);
    expect(text).not.toContain("苦".repeat(101));
  });

  it("同じ問い合わせからは同じ文面になる（再送防止キーで送り直すため）", () => {
    expect(buildLineEmergencyText(inquiry)).toBe(buildLineEmergencyText({ ...inquiry }));
  });

  it("LINE の上限（UTF-16 で5000）以内", () => {
    expect(buildLineEmergencyText({ ...inquiry, body: "🏠".repeat(4000) }).length).toBeLessThanOrEqual(LINE_TEXT_MAX_UTF16);
  });
});
