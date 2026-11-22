import { createSign, generateKeyPairSync } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { describe, expect, it } from "vitest";
import { authenticatePushRequest, createIdTokenVerifier, parsePushBody } from "./pubsub.js";

/**
 * テスト用の鍵で署名した本物の JWT を作り、google-auth-library の検証処理をそのまま動かす。
 * Google の公開鍵の取得（ネットワーク）だけを、テスト用の公開鍵に差し替える。
 */
const AUDIENCE = "https://example.vercel.app/api/webhooks/gmail";
const SERVICE_ACCOUNT = "pubsub-push@example-project.iam.gserviceaccount.com";
const KID = "test-key-1";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const certs = { [KID]: publicKey.export({ type: "spki", format: "pem" }).toString() };

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function signJwt(claims: Record<string, unknown>, options: { kid?: string; key?: typeof privateKey } = {}): string {
  const header = b64url({ alg: "RS256", typ: "JWT", kid: options.kid ?? KID });
  const now = Math.floor(Date.now() / 1000);
  const payload = b64url({
    iss: "https://accounts.google.com",
    aud: AUDIENCE,
    sub: "1234567890",
    email: SERVICE_ACCOUNT,
    email_verified: true,
    iat: now,
    exp: now + 3600,
    ...claims,
  });
  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(options.key ?? privateKey).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

const verify = createIdTokenVerifier({ client: new OAuth2Client(), audience: AUDIENCE, getCerts: () => Promise.resolve(certs) });
const authenticate = (authorization: string | null) =>
  authenticatePushRequest(authorization, { verify, serviceAccountEmail: SERVICE_ACCOUNT });

describe("authenticatePushRequest（JWT の検証）", () => {
  it("正しいトークンなら true", async () => {
    await expect(authenticate(`Bearer ${signJwt({})}`)).resolves.toBe(true);
  });

  it("サービスアカウントのメールアドレスは大文字・小文字を区別しない", async () => {
    await expect(authenticate(`Bearer ${signJwt({ email: SERVICE_ACCOUNT.toUpperCase() })}`)).resolves.toBe(true);
  });

  it("Authorization ヘッダーがない・Bearer でない場合は false", async () => {
    await expect(authenticate(null)).resolves.toBe(false);
    await expect(authenticate(signJwt({}))).resolves.toBe(false);
    await expect(authenticate("Basic abc")).resolves.toBe(false);
  });

  it("別の鍵で署名されたトークンは false", async () => {
    await expect(authenticate(`Bearer ${signJwt({}, { key: otherKey.privateKey })}`)).resolves.toBe(false);
  });

  it("知らない鍵 ID（kid）のトークンは false", async () => {
    await expect(authenticate(`Bearer ${signJwt({}, { kid: "unknown" })}`)).resolves.toBe(false);
  });

  it("宛先（aud）が違えば false", async () => {
    await expect(authenticate(`Bearer ${signJwt({ aud: "https://attacker.example.com" })}`)).resolves.toBe(false);
  });

  it("発行者（iss）が Google でなければ false", async () => {
    await expect(authenticate(`Bearer ${signJwt({ iss: "https://evil.example.com" })}`)).resolves.toBe(false);
  });

  it("有効期限が切れていれば false", async () => {
    const past = Math.floor(Date.now() / 1000) - 7200;
    await expect(authenticate(`Bearer ${signJwt({ iat: past - 3600, exp: past })}`)).resolves.toBe(false);
  });

  it("サービスアカウントが違えば false", async () => {
    await expect(authenticate(`Bearer ${signJwt({ email: "someone@example-project.iam.gserviceaccount.com" })}`)).resolves.toBe(false);
  });

  it("email_verified が true でなければ false", async () => {
    await expect(authenticate(`Bearer ${signJwt({ email_verified: false })}`)).resolves.toBe(false);
  });

  it("中身を改ざんしたトークンは false", async () => {
    const [h, , s] = signJwt({}).split(".");
    const forged = `${h}.${b64url({ aud: AUDIENCE, email: SERVICE_ACCOUNT, email_verified: true, iss: "https://accounts.google.com", exp: 9999999999, iat: 1 })}.${s}`;
    await expect(authenticate(`Bearer ${forged}`)).resolves.toBe(false);
  });
});

describe("parsePushBody", () => {
  const push = (data: unknown, extra: Record<string, unknown> = {}) => ({
    message: {
      data: Buffer.from(typeof data === "string" ? data : JSON.stringify(data)).toString("base64"),
      messageId: "pubsub-1",
      publishTime: "2026-11-21T00:00:00Z",
    },
    subscription: "projects/example-project/subscriptions/gmail-push",
    ...extra,
  });

  it("emailAddress と historyId を取り出す", () => {
    expect(parsePushBody(push({ emailAddress: "Inbox@Example.com", historyId: 9876543 }))).toEqual({
      emailAddress: "inbox@example.com",
      historyId: "9876543",
      pubsubMessageId: "pubsub-1",
    });
  });

  it("historyId が文字列でも受け付ける", () => {
    expect(parsePushBody(push({ emailAddress: "inbox@example.com", historyId: "123" }))?.historyId).toBe("123");
  });

  it.each([
    ["本文が push の形式でない", { foo: 1 }],
    ["data が JSON でない", push("not json")],
    ["emailAddress がない", push({ historyId: 1 })],
    ["historyId が数字でない", push({ emailAddress: "inbox@example.com", historyId: "abc" })],
    ["historyId が負の数", push({ emailAddress: "inbox@example.com", historyId: -1 })],
  ])("%s場合は null", (_label, body) => {
    expect(parsePushBody(body)).toBeNull();
  });
});
