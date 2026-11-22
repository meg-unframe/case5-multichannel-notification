import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Authorization: Bearer <secret> を照合する（Cron の呼び出しの認証）。
 * 長さの違いから推測されないよう、両方を SHA-256 にしてから timingSafeEqual で比較する。
 */
export function verifyBearer(authorization: string | null, secret: string): boolean {
  if (!authorization || secret === "") return false;
  const match = /^Bearer (.+)$/.exec(authorization);
  if (!match?.[1]) return false;
  const given = createHash("sha256").update(match[1]).digest();
  const expected = createHash("sha256").update(secret).digest();
  return timingSafeEqual(given, expected);
}
