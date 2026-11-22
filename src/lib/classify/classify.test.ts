import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import {
  buildClassifyParams,
  CLASSIFY_MAX_TOKENS,
  classifyInquiry,
  type ClassifierTransport,
} from "./classify.js";
import { SYSTEM_PROMPT } from "./prompt.js";
import { CLASSIFICATION_JSON_SCHEMA } from "./schema.js";

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;

const inquiry = { source: "line", body: "ワンルームの空きはありますか" } as const;

/** テスト用の応答（必要な項目だけを持つ） */
function fakeResponse(overrides: {
  text?: string | null;
  stop_reason?: string;
  model?: string;
  stop_details?: unknown;
  extraBlocks?: unknown[];
}): BetaMessage {
  const content: unknown[] = [
    { type: "thinking", thinking: "", signature: "sig" },
    ...(overrides.extraBlocks ?? []),
  ];
  if (overrides.text !== null) {
    content.push({ type: "text", text: overrides.text ?? "", citations: null });
  }
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: overrides.model ?? "claude-opus-5-5",
    content,
    stop_reason: overrides.stop_reason ?? "end_turn",
    stop_details: overrides.stop_details ?? null,
    usage: { input_tokens: 812, output_tokens: 96 },
  } as unknown as BetaMessage;
}

function transportReturning(response: BetaMessage): ClassifierTransport & ReturnType<typeof vi.fn> {
  return vi.fn(() => Promise.resolve(response));
}

function transportThrowing(error: unknown): ClassifierTransport {
  return vi.fn(() => Promise.reject(error instanceof Error ? error : new Error(String(error))));
}

const okJson = JSON.stringify({ category: "rental", confidence: 0.93, reason: "賃貸物件の空室確認のため" });

describe("buildClassifyParams", () => {
  it("structured outputs・effort low・システムプロンプトで送る", () => {
    const params = buildClassifyParams(inquiry, "claude-opus-5-5");
    expect(params.model).toBe("claude-opus-5-5");
    expect(params.max_tokens).toBe(CLASSIFY_MAX_TOKENS);
    expect(params.system).toBe(SYSTEM_PROMPT);
    expect(params.output_config).toEqual({
      effort: "low",
      format: { type: "json_schema", schema: CLASSIFICATION_JSON_SCHEMA },
    });
    expect(params.messages).toHaveLength(1);
    expect(params.messages[0]?.role).toBe("user");
  });

  it("thinking・tool_choice・temperature は送らない（Opus 5.5 では不要または 400 になるため）", () => {
    const params = buildClassifyParams(inquiry, "claude-opus-5-5");
    expect(params).not.toHaveProperty("thinking");
    expect(params).not.toHaveProperty("tool_choice");
    expect(params).not.toHaveProperty("temperature");
  });

  it("Opus 5.5 では server-side fallback（default）を有効にする", () => {
    const params = buildClassifyParams(inquiry, "claude-opus-5-5");
    expect(params.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(params.fallbacks).toBe("default");
  });

  it("fallback に対応していないモデルでは fallbacks を送らない", () => {
    const params = buildClassifyParams(inquiry, "claude-haiku-5-5");
    expect(params).not.toHaveProperty("fallbacks");
    expect(params).not.toHaveProperty("betas");
  });
});

describe("classifyInquiry: 成功", () => {
  it("分類結果・モデル・トークン数を返す", async () => {
    const transport = transportReturning(fakeResponse({ text: okJson }));
    const result = await classifyInquiry(inquiry, { transport, model: "claude-opus-5-5" });
    expect(result).toEqual({
      ok: true,
      category: "rental",
      confidence: 0.93,
      reason: "賃貸物件の空室確認のため",
      needsReview: false,
      model: "claude-opus-5-5",
      usage: { inputTokens: 812, outputTokens: 96 },
    });
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("確信度が 0.6 未満なら needsReview になる", async () => {
    const json = JSON.stringify({ category: "viewing", confidence: 0.55, reason: "内見の可能性がある" });
    const result = await classifyInquiry(inquiry, { transport: transportReturning(fakeResponse({ text: json })), model: "claude-opus-5-5" });
    expect(result.ok && result.needsReview).toBe(true);
  });

  it("確信度がちょうど 0.6 なら needsReview にならない", async () => {
    const json = JSON.stringify({ category: "viewing", confidence: 0.6, reason: "内見の依頼" });
    const result = await classifyInquiry(inquiry, { transport: transportReturning(fakeResponse({ text: json })), model: "claude-opus-5-5" });
    expect(result.ok && result.needsReview).toBe(false);
  });

  it("fallback が働いた場合は、実際に応答したモデルを返す", async () => {
    const response = fakeResponse({
      text: okJson,
      model: "claude-opus-4-8",
      extraBlocks: [{ type: "fallback", from: { model: "claude-opus-5-5" }, to: { model: "claude-opus-4-8" } }],
    });
    const result = await classifyInquiry(inquiry, { transport: transportReturning(response), model: "claude-opus-5-5" });
    expect(result.ok && result.model).toBe("claude-opus-4-8");
  });
});

describe("classifyInquiry: 応答の問題", () => {
  it("refusal は refusal として返す", async () => {
    const response = fakeResponse({ text: null, stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: "x" } });
    const result = await classifyInquiry(inquiry, { transport: transportReturning(response), model: "claude-opus-5-5" });
    expect(result).toMatchObject({ ok: false, kind: "refusal" });
    expect(!result.ok && result.message).toContain("cyber");
  });

  it("max_tokens で切れたら truncated として返す", async () => {
    const response = fakeResponse({ text: '{"category":"ren', stop_reason: "max_tokens" });
    const result = await classifyInquiry(inquiry, { transport: transportReturning(response), model: "claude-opus-5-5" });
    expect(result).toMatchObject({ ok: false, kind: "truncated" });
  });

  it.each([
    ["本文がない", null],
    ["JSON ではない", "賃貸だと思います"],
    ["分類が4つ以外", JSON.stringify({ category: "management", confidence: 0.9, reason: "管理" })],
    ["確信度が範囲外", JSON.stringify({ category: "sale", confidence: 1.4, reason: "売買" })],
    ["理由が空", JSON.stringify({ category: "sale", confidence: 0.9, reason: "  " })],
    ["余分な項目がある", JSON.stringify({ category: "sale", confidence: 0.9, reason: "売買", extra: 1 })],
  ])("%s場合は invalid_output として返す", async (_label, text) => {
    const result = await classifyInquiry(inquiry, { transport: transportReturning(fakeResponse({ text })), model: "claude-opus-5-5" });
    expect(result).toMatchObject({ ok: false, kind: "invalid_output" });
  });

  it("エラーメッセージに応答の内容を含めない", async () => {
    const leaked = "顧客の電話番号 090-0000-0000";
    const result = await classifyInquiry(inquiry, { transport: transportReturning(fakeResponse({ text: leaked })), model: "claude-opus-5-5" });
    expect(!result.ok && result.message).not.toContain("090-0000-0000");
  });
});

describe("classifyInquiry: API エラー", () => {
  const headers = new Headers();

  it.each([
    ["429 レート制限", new Anthropic.RateLimitError(429, undefined, "rate limited", headers), 429],
    ["500 サーバーエラー", new Anthropic.InternalServerError(500, undefined, "server error", headers), 500],
    ["529 過負荷", new Anthropic.InternalServerError(529, undefined, "overloaded", headers), 529],
  ])("%s は retryable", async (_label, error, status) => {
    const result = await classifyInquiry(inquiry, { transport: transportThrowing(error), model: "claude-opus-5-5" });
    expect(result).toEqual({ ok: false, kind: "retryable", message: `Claude API エラー（HTTP ${status}）`, status });
  });

  it.each([
    ["400 不正なリクエスト", new Anthropic.BadRequestError(400, undefined, "bad request", headers), 400],
    ["401 認証エラー", new Anthropic.AuthenticationError(401, undefined, "invalid key", headers), 401],
    ["404 モデルが見つからない", new Anthropic.NotFoundError(404, undefined, "model not found", headers), 404],
  ])("%s は permanent", async (_label, error, status) => {
    const result = await classifyInquiry(inquiry, { transport: transportThrowing(error), model: "claude-opus-5-5" });
    expect(result).toMatchObject({ ok: false, kind: "permanent", status });
  });

  it("接続エラーは retryable", async () => {
    const error = new Anthropic.APIConnectionError({ message: "socket hang up" });
    const result = await classifyInquiry(inquiry, { transport: transportThrowing(error), model: "claude-opus-5-5" });
    expect(result).toMatchObject({ ok: false, kind: "retryable" });
  });

  it("タイムアウトは retryable", async () => {
    const error = new Anthropic.APIConnectionTimeoutError();
    const result = await classifyInquiry(inquiry, { transport: transportThrowing(error), model: "claude-opus-5-5" });
    expect(result).toMatchObject({ ok: false, kind: "retryable" });
  });

  it("想定外の例外も投げずに retryable として返す", async () => {
    const result = await classifyInquiry(inquiry, { transport: transportThrowing(new TypeError("boom")), model: "claude-opus-5-5" });
    expect(result).toMatchObject({ ok: false, kind: "retryable" });
  });

  it("エラーメッセージに API の詳細メッセージを含めない", async () => {
    const error = new Anthropic.BadRequestError(400, undefined, "secret detail sk-ant-xxx", headers);
    const result = await classifyInquiry(inquiry, { transport: transportThrowing(error), model: "claude-opus-5-5" });
    expect(!result.ok && result.message).not.toContain("sk-ant-xxx");
  });
});
