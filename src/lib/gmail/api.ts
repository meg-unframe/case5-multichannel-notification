import { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import type { GmailApiEnv } from "../env.js";
import { gmailMessageSchema, historyPageSchema, type GmailMessage, type HistoryPage } from "./types.js";

/**
 * Gmail API の呼び出し（googleapis パッケージは使わず、fetch で REST API を呼ぶ）。
 * アクセストークンは OAuth2 のリフレッシュトークンから取得する。
 */

const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const REQUEST_TIMEOUT_MS = 15_000;

export class GmailApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "GmailApiError";
    this.status = status;
  }
}

export type GmailApi = {
  /** startHistoryId 以降の「メッセージの追加」履歴（INBOX）を取得する。古すぎる場合は 404 の GmailApiError */
  listHistory(startHistoryId: string, pageToken?: string): Promise<HistoryPage>;
  /** メッセージを取得する。削除済みなどで見つからなければ null */
  getMessage(id: string): Promise<GmailMessage | null>;
  /** 認証したアカウントのメールアドレスと現在の historyId */
  getProfile(): Promise<{ emailAddress: string; historyId: string }>;
  /** 受信トレイの変更を Pub/Sub のトピックへ通知するよう登録する（7日で切れるため毎日更新する） */
  watch(topicName: string): Promise<{ historyId: string; expiration: Date }>;
};

const profileSchema = z.object({ emailAddress: z.email(), historyId: z.string().regex(/^\d+$/) }).loose();
const watchSchema = z.object({ historyId: z.string().regex(/^\d+$/), expiration: z.string().regex(/^\d+$/) }).loose();

export type AccessTokenProvider = () => Promise<string>;

export function createOAuthAccessTokenProvider(env: GmailApiEnv): AccessTokenProvider {
  const client = new OAuth2Client({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET });
  client.setCredentials({ refresh_token: env.GOOGLE_REFRESH_TOKEN });
  return async () => {
    const { token } = await client.getAccessToken();
    if (!token) throw new GmailApiError(401, "Gmail のアクセストークンを取得できませんでした");
    return token;
  };
}

export function createGmailApi(options: {
  readonly getAccessToken: AccessTokenProvider;
  readonly fetch?: typeof fetch;
}): GmailApi {
  const doFetch = options.fetch ?? fetch;

  async function get(path: string, params: Readonly<Record<string, string>>): Promise<Response> {
    const url = new URL(`${GMAIL_BASE}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return doFetch(url, {
      headers: { authorization: `Bearer ${await options.getAccessToken()}`, accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }

  return {
    async listHistory(startHistoryId, pageToken) {
      const params: Record<string, string> = {
        startHistoryId,
        historyTypes: "messageAdded",
        labelId: "INBOX",
        maxResults: "100",
      };
      if (pageToken) params.pageToken = pageToken;
      const response = await get("/history", params);
      if (!response.ok) throw new GmailApiError(response.status, `history.list が失敗しました（HTTP ${response.status}）`);
      const parsed = historyPageSchema.safeParse(await response.json());
      if (!parsed.success) throw new GmailApiError(502, "history.list の応答の形式が想定と違います");
      return parsed.data;
    },

    async getMessage(id) {
      const response = await get(`/messages/${encodeURIComponent(id)}`, { format: "full" });
      if (response.status === 404) return null;
      if (!response.ok) throw new GmailApiError(response.status, `messages.get が失敗しました（HTTP ${response.status}）`);
      const parsed = gmailMessageSchema.safeParse(await response.json());
      if (!parsed.success) throw new GmailApiError(502, "messages.get の応答の形式が想定と違います");
      return parsed.data;
    },

    async getProfile() {
      const response = await get("/profile", {});
      if (!response.ok) throw new GmailApiError(response.status, `getProfile が失敗しました（HTTP ${response.status}）`);
      const parsed = profileSchema.safeParse(await response.json());
      if (!parsed.success) throw new GmailApiError(502, "getProfile の応答の形式が想定と違います");
      return { emailAddress: parsed.data.emailAddress.toLowerCase(), historyId: parsed.data.historyId };
    },

    async watch(topicName) {
      const response = await doFetch(new URL(`${GMAIL_BASE}/watch`), {
        method: "POST",
        headers: {
          authorization: `Bearer ${await options.getAccessToken()}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({ topicName, labelIds: ["INBOX"], labelFilterBehavior: "include" }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) throw new GmailApiError(response.status, `watch が失敗しました（HTTP ${response.status}）`);
      const parsed = watchSchema.safeParse(await response.json());
      if (!parsed.success) throw new GmailApiError(502, "watch の応答の形式が想定と違います");
      return { historyId: parsed.data.historyId, expiration: new Date(Number(parsed.data.expiration)) };
    },
  };
}
