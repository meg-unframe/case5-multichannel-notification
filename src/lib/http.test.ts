import { describe, expect, it } from "vitest";
import { jsonResponse, methodNotAllowed, parseJson, readRawBody } from "./http.js";

describe("readRawBody", () => {
  it("本文をバイト列と文字列で返す", async () => {
    const result = await readRawBody(new Request("https://example.com", { method: "POST", body: "こんにちは" }));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.text).toBe("こんにちは");
      expect(result.bytes.equals(Buffer.from("こんにちは", "utf8"))).toBe(true);
    }
  });

  it("上限を超える本文は 413", async () => {
    const result = await readRawBody(new Request("https://example.com", { method: "POST", body: "x".repeat(11) }), 10);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(413);
  });

  it("Content-Length が上限を超えていれば読まずに 413", async () => {
    const request = new Request("https://example.com", {
      method: "POST",
      body: "small",
      headers: { "content-length": "999999999" },
    });
    const result = await readRawBody(request, 10);
    expect(!result.ok && result.response.status).toBe(413);
  });
});

describe("parseJson", () => {
  it("JSON を読む", () => {
    expect(parseJson('{"a":1}')).toEqual({ a: 1 });
  });
  it("読めなければ undefined", () => {
    expect(parseJson("{")).toBeUndefined();
  });
});

describe("レスポンス", () => {
  it("jsonResponse はキャッシュさせない", async () => {
    const response = jsonResponse(201, { ok: true });
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true });
  });
  it("methodNotAllowed は 405 と Allow ヘッダー", () => {
    const response = methodNotAllowed("POST");
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });
});
