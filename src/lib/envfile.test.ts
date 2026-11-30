import { describe, expect, it } from "vitest";
import { setEnvValue } from "./envfile.js";

const base = "# コメント\nA=1\nGOOGLE_REFRESH_TOKEN=\nB=2\n";

describe("setEnvValue", () => {
  it("空の行だけを置き換え、ほかの行はそのまま残す", () => {
    const result = setEnvValue(base, "GOOGLE_REFRESH_TOKEN", "1//abc", { overwrite: false });
    expect(result).toEqual({ ok: true, action: "replaced", text: "# コメント\nA=1\nGOOGLE_REFRESH_TOKEN=1//abc\nB=2\n" });
  });

  it("値が入っていれば、overwrite なしでは書き換えない", () => {
    const text = base.replace("GOOGLE_REFRESH_TOKEN=", "GOOGLE_REFRESH_TOKEN=old");
    expect(setEnvValue(text, "GOOGLE_REFRESH_TOKEN", "new", { overwrite: false })).toEqual({ ok: false, reason: "already_set" });
    const replaced = setEnvValue(text, "GOOGLE_REFRESH_TOKEN", "new", { overwrite: true });
    expect(replaced.ok && replaced.text).toContain("GOOGLE_REFRESH_TOKEN=new\n");
  });

  it("行がなければ末尾に追加する（末尾に改行がなくても行をまたがない）", () => {
    expect(setEnvValue("A=1", "C", "x", { overwrite: false })).toEqual({ ok: true, action: "appended", text: "A=1\nC=x\n" });
  });

  it("コメントにされた行や、名前の一部が一致する行は対象にしない", () => {
    const text = "# GOOGLE_REFRESH_TOKEN=old\nMY_GOOGLE_REFRESH_TOKEN=keep\n";
    const result = setEnvValue(text, "GOOGLE_REFRESH_TOKEN", "v", { overwrite: false });
    expect(result).toEqual({ ok: true, action: "appended", text: `${text}GOOGLE_REFRESH_TOKEN=v\n` });
  });

  it("同じ名前の行が2つあれば書き換えない", () => {
    expect(setEnvValue("K=\nK=\n", "K", "v", { overwrite: true })).toEqual({ ok: false, reason: "duplicate_key" });
  });

  it.each(["", " v", "v ", "a\nb", 'a"b', "a'b"])("不正な値 %j は書き込まない", (value) => {
    expect(setEnvValue(base, "GOOGLE_REFRESH_TOKEN", value, { overwrite: true })).toEqual({ ok: false, reason: "invalid_value" });
  });
});
