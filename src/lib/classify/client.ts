import Anthropic from "@anthropic-ai/sdk";
import type { ClaudeEnv } from "../env.js";
import type { ClassifierTransport } from "./classify.js";

/**
 * Claude API のクライアント。
 *
 * 再試行は主にキュー側（1分ごとの tick）で行う。SDK の自動再試行は1回までにして、
 * 1件の処理が長引いて緊急通知（5分以内）を遅らせないようにする。
 */
export const CLAUDE_TIMEOUT_MS = 30_000;
export const CLAUDE_MAX_RETRIES = 1;

export function createAnthropicClient(env: ClaudeEnv): Anthropic {
  return new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY,
    timeout: CLAUDE_TIMEOUT_MS,
    maxRetries: CLAUDE_MAX_RETRIES,
  });
}

/** 分類モジュールに渡す送信関数（テストでは偽物に差し替える） */
export function createClassifierTransport(client: Anthropic): ClassifierTransport {
  return (params) => client.beta.messages.create(params);
}
