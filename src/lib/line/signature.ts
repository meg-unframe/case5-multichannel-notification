import { createHmac, timingSafeEqual } from "node:crypto";

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * LINE の Webhook 署名（x-line-signature）を検証する。
 * チャネルシークレットを鍵に、受け取った本文（バイト列そのもの）の HMAC-SHA256 を計算し、
 * Base64 にした値と比較する。比較は時間差で推測されない timingSafeEqual を使う。
 */
export function verifyLineSignature(rawBody: Buffer, signature: string | null, channelSecret: string): boolean {
  if (!signature || !BASE64.test(signature) || channelSecret === "") {
    return false;
  }
  const expected = createHmac("sha256", channelSecret).update(rawBody).digest();
  const given = Buffer.from(signature, "base64");
  if (given.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(given, expected);
}
