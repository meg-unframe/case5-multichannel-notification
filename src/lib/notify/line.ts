import { errorName } from "../log.js";
import type { SendResult } from "./types.js";

/**
 * LINE Messaging API のプッシュメッセージ（POST https://api.line.me/v2/bot/message/push）。
 *
 * 再送防止: X-Line-Retry-Key に UUID を付けると、同じキーの2回目以降は送られず 409 が返る（有効期間24時間）。
 * 問い合わせ ID（UUID）をキーにして、同じクレームの緊急通知を二度送らないようにする。
 *
 * 公式ドキュメントによる再試行の判断
 * - 500・タイムアウト → 再試行してよい
 * - 409 → すでに受け付け済み（成功として扱う）
 * - そのほかの 4xx → 再試行しても結果は変わらない
 *   ただし 429 のうちレート制限は時間をおけば通るため retryable とし、
 *   月の送信上限（"You have reached your monthly limit."）は retryable にしない
 */

const ENDPOINT = "https://api.line.me/v2/bot/message/push";
const TIMEOUT_MS = 10_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type LinePushClient = {
  pushText(input: { readonly to: string; readonly text: string; readonly retryKey: string }): Promise<SendResult>;
};

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function sentMessageId(body: unknown): string | null {
  const sent = (body as { sentMessages?: { id?: unknown }[] } | undefined)?.sentMessages;
  const id = Array.isArray(sent) ? sent[0]?.id : undefined;
  return typeof id === "string" ? id : null;
}

export function createLinePushClient(options: { readonly channelAccessToken: string; readonly fetch?: typeof fetch }): LinePushClient {
  const doFetch = options.fetch ?? fetch;
  return {
    async pushText({ to, text, retryKey }) {
      if (!UUID.test(retryKey)) {
        return { ok: false, retryable: false, error: "invalid_retry_key" };
      }
      let response: Response;
      try {
        response = await doFetch(ENDPOINT, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.channelAccessToken}`,
            "content-type": "application/json",
            "x-line-retry-key": retryKey,
          },
          body: JSON.stringify({ to, messages: [{ type: "text", text }] }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        return { ok: false, retryable: true, error: `network:${errorName(error)}` };
      }

      if (response.status === 200) {
        return { ok: true, externalRef: sentMessageId(await readJson(response)) };
      }
      if (response.status === 409) {
        // 同じ再送防止キーのリクエストはすでに受け付け済み（前回送れている）
        return { ok: true, externalRef: response.headers.get("x-line-accepted-request-id") ?? sentMessageId(await readJson(response)) };
      }
      if (response.status === 429) {
        const body = (await readJson(response)) as { message?: unknown } | undefined;
        const monthly = typeof body?.message === "string" && /monthly limit/i.test(body.message);
        return monthly
          ? { ok: false, retryable: false, error: "monthly_limit" }
          : { ok: false, retryable: true, error: "http_429" };
      }
      return { ok: false, retryable: response.status >= 500, error: `http_${response.status}` };
    },
  };
}
