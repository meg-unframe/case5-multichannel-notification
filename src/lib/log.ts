/**
 * 構造化ログ（1行1JSON。Vercel のログで検索しやすくする）。
 *
 * 問い合わせ本文・送信者・秘密情報は渡さないこと。渡すのは件数・ID・種類などに限る。
 */
export type LogLevel = "info" | "warn" | "error";
export type LogFields = Readonly<Record<string, string | number | boolean | null | undefined>>;
export type Logger = (level: LogLevel, event: string, fields?: LogFields) => void;

export const consoleLogger: Logger = (level, event, fields = {}) => {
  const line = JSON.stringify({ level, event, ...fields, at: new Date().toISOString() });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
};

/** テストなどでログを捨てる */
export const silentLogger: Logger = () => {};

/** エラーから記録してよい情報（名前だけ）を取り出す。メッセージには本文などが含まれうるため使わない */
export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
