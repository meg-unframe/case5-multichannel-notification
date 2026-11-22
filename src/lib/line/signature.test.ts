import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyLineSignature } from "./signature.js";

const secret = "test-channel-secret";
const body = Buffer.from(JSON.stringify({ destination: "Uxxx", events: [{ type: "message" }] }), "utf8");
const sign = (bytes: Buffer, key = secret) => createHmac("sha256", key).update(bytes).digest("base64");

describe("verifyLineSignature", () => {
  it("正しい署名なら true", () => {
    expect(verifyLineSignature(body, sign(body), secret)).toBe(true);
  });

  it("日本語を含む本文でもバイト列で検証する", () => {
    const jp = Buffer.from('{"events":[{"message":{"text":"内見したいです"}}]}', "utf8");
    expect(verifyLineSignature(jp, sign(jp), secret)).toBe(true);
  });

  it("署名がなければ false", () => {
    expect(verifyLineSignature(body, null, secret)).toBe(false);
    expect(verifyLineSignature(body, "", secret)).toBe(false);
  });

  it("別の鍵で作った署名は false", () => {
    expect(verifyLineSignature(body, sign(body, "other-secret"), secret)).toBe(false);
  });

  it("本文が1バイトでも改ざんされていれば false", () => {
    const tampered = Buffer.from(body);
    tampered[tampered.length - 2] = 0x20;
    expect(verifyLineSignature(tampered, sign(body), secret)).toBe(false);
  });

  it("Base64 でない署名・長さが違う署名は false", () => {
    expect(verifyLineSignature(body, "not base64 !!", secret)).toBe(false);
    expect(verifyLineSignature(body, Buffer.from("short").toString("base64"), secret)).toBe(false);
  });

  it("チャネルシークレットが空なら常に false", () => {
    expect(verifyLineSignature(body, sign(body, ""), "")).toBe(false);
  });
});
