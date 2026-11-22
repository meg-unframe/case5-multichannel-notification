import { errorName } from "../log.js";
import type { SlackMessage } from "./format.js";
import type { SendResult } from "./types.js";

/**
 * Slack の chat.postMessage（https://slack.com/api/chat.postMessage）で投稿する。
 * 公式 SDK は使わず fetch で呼ぶ。例外は投げず SendResult を返す。
 *
 * 再試行の判断（公式ドキュメントに「再試行してよい」と明記された一覧はないため、本案件での判断）
 * - HTTP 429（Retry-After 付き）・5xx・接続エラー・タイムアウト → retryable
 * - ok: false のうち、一時的な障害を表すコード → retryable
 * - それ以外の ok: false（channel_not_found・not_in_channel・invalid_auth など） → 設定の見直しが必要
 */

const ENDPOINT = "https://slack.com/api/chat.postMessage";
const TIMEOUT_MS = 10_000;
const RETRYABLE_ERRORS = new Set(["ratelimited", "rate_limited", "internal_error", "fatal_error", "service_unavailable", "request_timeout"]);

export type SlackClient = {
  postMessage(channel: string, message: SlackMessage): Promise<SendResult>;
};

function retryAfter(response: Response): number | undefined {
  const value = Number(response.headers.get("retry-after"));
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function createSlackClient(options: { readonly token: string; readonly fetch?: typeof fetch }): SlackClient {
  const doFetch = options.fetch ?? fetch;
  return {
    async postMessage(channel, message) {
      let response: Response;
      try {
        response = await doFetch(ENDPOINT, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.token}`,
            "content-type": "application/json; charset=utf-8",
          },
          body: JSON.stringify({
            channel,
            text: message.text,
            blocks: message.blocks,
            unfurl_links: false,
            unfurl_media: false,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        return { ok: false, retryable: true, error: `network:${errorName(error)}` };
      }

      if (response.status === 429) {
        const seconds = retryAfter(response);
        return seconds === undefined
          ? { ok: false, retryable: true, error: "http_429" }
          : { ok: false, retryable: true, error: "http_429", retryAfterSeconds: seconds };
      }
      if (!response.ok) {
        return { ok: false, retryable: response.status >= 500, error: `http_${response.status}` };
      }

      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return { ok: false, retryable: true, error: "invalid_response" };
      }
      const data = body as { ok?: unknown; ts?: unknown; error?: unknown };
      if (data.ok === true) {
        return { ok: true, externalRef: typeof data.ts === "string" ? data.ts : null };
      }
      const code = typeof data.error === "string" && /^[a-z_]{1,64}$/.test(data.error) ? data.error : "unknown_error";
      return { ok: false, retryable: RETRYABLE_ERRORS.has(code), error: code };
    },
  };
}
