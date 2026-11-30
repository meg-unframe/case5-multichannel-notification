/**
 * .env 形式のテキストで、1つの変数の値を書き換える（ローカルのスクリプト用）。
 *
 * - `KEY=` の行があればその行だけを置き換え、ほかの行（コメント・空行・並び順）はそのまま残す
 * - 行がなければ末尾に追加する
 * - すでに値が入っていれば、overwrite が true のときだけ置き換える
 */
export type SetEnvValueResult =
  | { readonly ok: true; readonly text: string; readonly action: "replaced" | "appended" }
  | { readonly ok: false; readonly reason: "already_set" | "duplicate_key" | "invalid_value" };

const KEY = /^[A-Z][A-Z0-9_]*$/;

export function setEnvValue(text: string, key: string, value: string, options: { readonly overwrite: boolean }): SetEnvValueResult {
  if (!KEY.test(key)) throw new Error(`変数名が不正です: ${key}`);
  // 改行・引用符・前後の空白を含む値は、.env の解釈がずれるため書き込まない
  if (value === "" || /[\r\n"'`]/.test(value) || value.trim() !== value) {
    return { ok: false, reason: "invalid_value" };
  }

  const lines = text.split("\n");
  const indexes = lines.flatMap((line, index) => (line.startsWith(`${key}=`) ? [index] : []));
  if (indexes.length > 1) return { ok: false, reason: "duplicate_key" };

  const index = indexes[0];
  if (index === undefined) {
    const body = text === "" || text.endsWith("\n") ? text : `${text}\n`;
    return { ok: true, text: `${body}${key}=${value}\n`, action: "appended" };
  }

  const current = (lines[index] ?? "").slice(key.length + 1).trim();
  if (current !== "" && !options.overwrite) return { ok: false, reason: "already_set" };

  lines[index] = `${key}=${value}`;
  return { ok: true, text: lines.join("\n"), action: "replaced" };
}
