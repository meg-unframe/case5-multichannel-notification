import { describe, expect, it } from "vitest";
import { verifyBearer } from "./auth.js";

const secret = "t".repeat(40);

describe("verifyBearer", () => {
  it("一致すれば true", () => {
    expect(verifyBearer(`Bearer ${secret}`, secret)).toBe(true);
  });
  it("値が違えば false（長さが違っても例外にならない）", () => {
    expect(verifyBearer("Bearer wrong", secret)).toBe(false);
    expect(verifyBearer(`Bearer ${secret}x`, secret)).toBe(false);
  });
  it("ヘッダーがない・Bearer でない・値が空なら false", () => {
    expect(verifyBearer(null, secret)).toBe(false);
    expect(verifyBearer(secret, secret)).toBe(false);
    expect(verifyBearer("Bearer ", secret)).toBe(false);
  });
  it("秘密の値が空なら常に false", () => {
    expect(verifyBearer("Bearer ", "")).toBe(false);
    expect(verifyBearer("Bearer x", "")).toBe(false);
  });
});
