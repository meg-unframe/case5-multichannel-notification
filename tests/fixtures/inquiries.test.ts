import { describe, expect, it } from "vitest";
import { loadFixtureInquiries } from "./inquiries.js";

const inquiries = loadFixtureInquiries();

function countBy<T>(items: readonly T[], key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const k = key(item);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

describe("検証用問い合わせ（22件）", () => {
  it("22件ある", () => {
    expect(inquiries).toHaveLength(22);
  });

  it("ID は T01〜T22 の連番", () => {
    expect(inquiries.map((i) => i.id)).toEqual(Array.from({ length: 22 }, (_, n) => `T${String(n + 1).padStart(2, "0")}`));
  });

  it("通常の問い合わせは4分類が各5件", () => {
    const normal = inquiries.filter((i) => i.kind === "normal");
    expect(countBy(normal, (i) => i.expected)).toEqual({ rental: 5, sale: 5, viewing: 5, complaint: 5 });
  });

  it("境界ケースは重複1件・曖昧1件", () => {
    expect(countBy(inquiries.filter((i) => i.kind !== "normal"), (i) => i.kind)).toEqual({ duplicate: 1, ambiguous: 1 });
  });

  it("Gmail と LINE が11件ずつ", () => {
    expect(countBy(inquiries, (i) => i.source)).toEqual({ gmail: 11, line: 11 });
  });

  it("重複ケースは元の問い合わせと送信元・外部ID・本文・正解が同じ", () => {
    for (const dup of inquiries.filter((i) => i.kind === "duplicate")) {
      const original = inquiries.find((i) => i.id === dup.duplicate_of);
      expect(original).toBeDefined();
      expect(dup.source).toBe(original?.source);
      expect(dup.external_id).toBe(original?.external_id);
      expect(dup.body).toBe(original?.body);
      expect(dup.expected).toBe(original?.expected);
    }
  });

  it("重複ケース以外は (送信元, 外部ID) が重複しない", () => {
    const keys = inquiries.filter((i) => i.kind !== "duplicate").map((i) => `${i.source}:${i.external_id}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("曖昧ケース（クレームの要素を含む）は complaint が正解", () => {
    for (const item of inquiries.filter((i) => i.kind === "ambiguous")) {
      expect(item.expected).toBe("complaint");
    }
  });

  it("メールには件名があり、LINE には件名がない", () => {
    for (const item of inquiries) {
      if (item.source === "gmail") expect(item.subject).not.toBeNull();
      else expect(item.subject).toBeNull();
    }
  });

  it("連絡先は架空のもの（メールは example.com、LINE は U + 32桁の16進数）", () => {
    for (const item of inquiries) {
      if (item.source === "gmail") expect(item.sender).toMatch(/@example\.com$/);
      else expect(item.sender).toMatch(/^U[0-9a-f]{32}$/);
    }
  });

  it("データベースの制約（本文20000文字以内、外部ID 512文字以内）を満たす", () => {
    for (const item of inquiries) {
      expect([...item.body].length).toBeLessThanOrEqual(20000);
      expect(item.external_id.length).toBeLessThanOrEqual(512);
    }
  });
});
