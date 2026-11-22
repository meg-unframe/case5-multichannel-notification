import type { OAuth2Client, TokenPayload } from "google-auth-library";
import { z } from "zod";

/**
 * Cloud Pub/Sub の push 通知（Gmail の変更通知）の検証と読み取り。
 *
 * Pub/Sub は push のたびに、Google が署名した JWT（OIDC トークン）を
 * Authorization: Bearer で送ってくる。署名・宛先（aud）・発行者（iss）・有効期限に加え、
 * email が push 用サービスアカウントと一致し、email_verified が true であることを確かめる。
 */

export const GOOGLE_ISSUERS = ["accounts.google.com", "https://accounts.google.com"];

/** トークンを検証して中身を返す。無効なら例外を投げる */
export type IdTokenVerifier = (token: string) => Promise<TokenPayload>;

type Certs = Parameters<OAuth2Client["verifySignedJwtWithCertsAsync"]>[1];

export function createIdTokenVerifier(options: {
  readonly client: OAuth2Client;
  readonly audience: string;
  /** 検証に使う公開鍵（テストで差し替える）。省略時は Google の公開鍵を取得する（取得結果はクライアントがキャッシュする） */
  readonly getCerts?: () => Promise<Certs>;
}): IdTokenVerifier {
  const getCerts = options.getCerts ?? (async () => (await options.client.getFederatedSignonCertsAsync()).certs);
  return async (token) => {
    const ticket = await options.client.verifySignedJwtWithCertsAsync(token, await getCerts(), options.audience, GOOGLE_ISSUERS);
    const payload = ticket.getPayload();
    if (!payload) throw new Error("token payload is empty");
    return payload;
  };
}

const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

export async function authenticatePushRequest(
  authorization: string | null,
  options: { readonly verify: IdTokenVerifier; readonly serviceAccountEmail: string },
): Promise<boolean> {
  const token = BEARER.exec(authorization ?? "")?.[1];
  if (!token) return false;
  let payload: TokenPayload;
  try {
    payload = await options.verify(token);
  } catch {
    return false;
  }
  return (
    payload.email_verified === true &&
    typeof payload.email === "string" &&
    payload.email.toLowerCase() === options.serviceAccountEmail.toLowerCase()
  );
}

const pushBodySchema = z
  .object({
    message: z.object({ data: z.string().min(1), messageId: z.string().optional() }).loose(),
    subscription: z.string().optional(),
  })
  .loose();

const notificationSchema = z.object({
  emailAddress: z.email(),
  historyId: z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]),
});

export type GmailNotification = {
  readonly emailAddress: string;
  readonly historyId: string;
  readonly pubsubMessageId: string | null;
};

/** push の本文から Gmail の通知（emailAddress, historyId）を取り出す。形式が違えば null */
export function parsePushBody(body: unknown): GmailNotification | null {
  const push = pushBodySchema.safeParse(body);
  if (!push.success) return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(push.data.message.data, "base64").toString("utf8"));
  } catch {
    return null;
  }
  const notification = notificationSchema.safeParse(decoded);
  if (!notification.success) return null;
  return {
    emailAddress: notification.data.emailAddress.toLowerCase(),
    historyId: String(notification.data.historyId),
    pubsubMessageId: push.data.message.messageId ?? null,
  };
}
