import { describe, expect, it } from "vitest";
import { decodeBody, extractBody, extractMail, htmlToText, parseFromAddress } from "./mime.js";
import type { GmailMessage, GmailPart } from "./types.js";

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");
// 「こんにちは」を ISO-2022-JP で表したバイト列（node の TextDecoder で確認済み）
const ISO2022JP_KONNICHIWA = "GyRCJDMkcyRLJEEkTxsoQg";

const textPart = (text: string, mimeType = "text/plain", charset = "UTF-8"): GmailPart => ({
  mimeType,
  headers: [{ name: "Content-Type", value: `${mimeType}; charset="${charset}"` }],
  body: { data: b64(text), size: text.length },
});

describe("parseFromAddress", () => {
  it.each([
    ["山田 太郎 <Taro@Example.com>", "taro@example.com"],
    ['"Yamada, Taro" <taro@example.com>', "taro@example.com"],
    ["taro@example.com", "taro@example.com"],
    ["名前だけ", null],
    [null, null],
  ])("%s → %s", (from, expected) => {
    expect(parseFromAddress(from)).toBe(expected);
  });
});

describe("decodeBody", () => {
  it("UTF-8 の base64url を解読する", () => {
    expect(decodeBody(b64("空室はありますか"), "utf-8")).toBe("空室はありますか");
  });

  it("ISO-2022-JP を解読する", () => {
    expect(decodeBody(ISO2022JP_KONNICHIWA, "iso-2022-jp")).toBe("こんにちは");
  });

  it("charset の表示と違って中身が UTF-8 なら UTF-8 として読む", () => {
    expect(decodeBody(b64("内見の予約"), "iso-2022-jp")).toBe("内見の予約");
  });

  it("対応していない charset 名なら UTF-8 として読む", () => {
    expect(decodeBody(b64("売却の相談"), "x-unknown-charset")).toBe("売却の相談");
  });
});

describe("htmlToText", () => {
  it("タグ・script・style を取り除き、改行と文字参照を戻す", () => {
    const html = "<html><head><style>p{}</style></head><body><p>騒音&amp;振動</p><script>alert(1)</script>改行<br/>&#x3042;&#12354;&nbsp;x</body></html>";
    expect(htmlToText(html)).toBe("騒音&振動\n改行\nああ x");
  });
});

describe("extractBody", () => {
  it("単一パートの text/plain", () => {
    expect(extractBody(textPart("お湯が出ません\r\n\r\n\r\n至急お願いします  "))).toBe("お湯が出ません\n\n至急お願いします");
  });

  it("multipart/alternative では text/plain を優先する", () => {
    const payload: GmailPart = {
      mimeType: "multipart/alternative",
      parts: [textPart("<p>HTML版</p>", "text/html"), textPart("テキスト版")],
    };
    expect(extractBody(payload)).toBe("テキスト版");
  });

  it("text/html しかなければタグを取り除く", () => {
    expect(extractBody({ mimeType: "multipart/alternative", parts: [textPart("<div>HTMLだけ</div>", "text/html")] })).toBe("HTMLだけ");
  });

  it("入れ子の multipart/mixed から本文を探し、添付ファイルは使わない", () => {
    const payload: GmailPart = {
      mimeType: "multipart/mixed",
      parts: [
        { ...textPart("添付のテキスト"), filename: "memo.txt" },
        { mimeType: "multipart/alternative", parts: [textPart("本文です")] },
      ],
    };
    expect(extractBody(payload)).toBe("本文です");
  });

  it("Content-Disposition: attachment のパートも使わない", () => {
    const attachment: GmailPart = {
      ...textPart("添付"),
      headers: [
        { name: "Content-Type", value: "text/plain; charset=UTF-8" },
        { name: "Content-Disposition", value: "attachment; filename=a.txt" },
      ],
    };
    expect(extractBody({ mimeType: "multipart/mixed", parts: [attachment] })).toBe("");
  });

  it("ISO-2022-JP の本文", () => {
    const part: GmailPart = {
      mimeType: "text/plain",
      headers: [{ name: "Content-Type", value: "text/plain; charset=ISO-2022-JP" }],
      body: { data: ISO2022JP_KONNICHIWA },
    };
    expect(extractBody(part)).toBe("こんにちは");
  });

  it("本文がなければ空文字", () => {
    expect(extractBody(undefined)).toBe("");
    expect(extractBody({ mimeType: "text/plain", body: { size: 0 } })).toBe("");
  });
});

describe("extractMail", () => {
  const message: GmailMessage = {
    id: "18c0000000000001",
    labelIds: ["INBOX", "UNREAD"],
    internalDate: "1795000000000",
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "Subject", value: " 内見の予約をお願いします " },
        { name: "From", value: "佐藤 花子 <hanako@example.com>" },
        { name: "Content-Type", value: "text/plain; charset=UTF-8" },
      ],
      body: { data: b64("土曜日の午前に見学できますか") },
    },
  };

  it("件名・送信元・本文・受信時刻を取り出す", () => {
    expect(extractMail(message)).toEqual({
      subject: "内見の予約をお願いします",
      fromAddress: "hanako@example.com",
      body: "土曜日の午前に見学できますか",
      receivedAt: new Date(1795000000000),
    });
  });

  it("件名がなければ null、internalDate がなければ現在時刻", () => {
    const now = new Date("2026-11-21T00:00:00Z");
    const mail = extractMail({ id: "x", payload: { mimeType: "text/plain", body: { data: b64("本文") } } }, () => now);
    expect(mail.subject).toBeNull();
    expect(mail.receivedAt).toBe(now);
  });
});
