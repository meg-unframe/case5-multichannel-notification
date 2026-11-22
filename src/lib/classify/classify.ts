import Anthropic from "@anthropic-ai/sdk";
import { REVIEW_CONFIDENCE_THRESHOLD, type Category } from "./categories.js";
import { buildUserContent, SYSTEM_PROMPT, type InquiryForPrompt } from "./prompt.js";
import { CLASSIFICATION_JSON_SCHEMA, classificationOutputSchema } from "./schema.js";

type BetaCreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type BetaMessage = Anthropic.Beta.Messages.BetaMessage;

/** Claude API への送信関数。本番では client.beta.messages.create、テストでは偽物を使う */
export type ClassifierTransport = (params: BetaCreateParams) => Promise<BetaMessage>;

/**
 * 分類の出力上限。thinking は常に有効（Claude Opus 5.5 では無効にできない）で、
 * その分も max_tokens に含まれるため、出力 JSON より十分大きくしておく
 */
export const CLASSIFY_MAX_TOKENS = 4096;

/**
 * 応答の拒否時に別モデルで自動的にやり直す server-side fallback に対応したモデル。
 * これ以外のモデル（Haiku など）では fallbacks を送らない
 */
const SERVER_SIDE_FALLBACK_MODELS: ReadonlySet<string> = new Set([
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-5",
  "claude-fable-5-2",
  "claude-fable-5-1",
]);
const SERVER_SIDE_FALLBACK_BETA = "server-side-fallback-2026-07-01";

export type ClassificationSuccess = {
  readonly ok: true;
  readonly category: Category;
  readonly confidence: number;
  readonly reason: string;
  /** 確信度がしきい値未満で、人の確認が必要 */
  readonly needsReview: boolean;
  /** 実際に応答したモデル（fallback が働いた場合は依頼したモデルと異なる） */
  readonly model: string;
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number };
};

/**
 * 失敗の種類
 * - retryable:      一時的な失敗（429・5xx・接続エラー・タイムアウト）。キューで再試行する
 * - permanent:      再試行しても直らない（400・401・403・404 など）。設定の見直しが必要
 * - refusal:        モデルが応答を拒否した（fallback 先も含めて拒否）
 * - truncated:      出力が max_tokens で途中で切れた
 * - invalid_output: 応答の形式が想定と違う
 */
export type ClassificationFailureKind = "retryable" | "permanent" | "refusal" | "truncated" | "invalid_output";

export type ClassificationFailure = {
  readonly ok: false;
  readonly kind: ClassificationFailureKind;
  /** 記録用の短い説明。問い合わせ本文や秘密情報は含めない */
  readonly message: string;
  readonly status?: number;
};

export type ClassificationResult = ClassificationSuccess | ClassificationFailure;

export type ClassifyOptions = {
  readonly transport: ClassifierTransport;
  readonly model: string;
};

export function buildClassifyParams(inquiry: InquiryForPrompt, model: string): BetaCreateParams {
  const params: BetaCreateParams = {
    model,
    max_tokens: CLASSIFY_MAX_TOKENS,
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: buildUserContent(inquiry) }],
    output_config: {
      effort: "low",
      format: { type: "json_schema", schema: CLASSIFICATION_JSON_SCHEMA },
    },
  };
  if (SERVER_SIDE_FALLBACK_MODELS.has(model)) {
    params.betas = [SERVER_SIDE_FALLBACK_BETA];
    params.fallbacks = "default";
  }
  return params;
}

function failure(kind: ClassificationFailureKind, message: string, status?: number): ClassificationFailure {
  return status === undefined ? { ok: false, kind, message } : { ok: false, kind, message, status };
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

/** SDK のエラーを失敗の種類に変換する（具体的なクラスから順に判定する） */
export function toFailure(error: unknown): ClassificationFailure {
  // APIConnectionError（タイムアウトを含む）は APIError のサブクラスなので先に判定する
  if (error instanceof Anthropic.APIConnectionError) {
    return failure("retryable", `Claude API に接続できませんでした（${error.name}）`);
  }
  if (error instanceof Anthropic.APIError) {
    const status = typeof error.status === "number" ? error.status : undefined;
    if (status === undefined) {
      return failure("retryable", `Claude API エラー（ステータス不明）`);
    }
    const kind = isRetryableStatus(status) ? "retryable" : "permanent";
    return failure(kind, `Claude API エラー（HTTP ${status}）`, status);
  }
  return failure("retryable", "Claude API の呼び出し中に想定外のエラーが発生しました");
}

/** 応答を検査して分類結果にする */
export function interpretResponse(response: BetaMessage): ClassificationResult {
  if (response.stop_reason === "refusal") {
    const category = response.stop_details?.category ?? "unknown";
    return failure("refusal", `モデルが応答を拒否しました（category: ${category}）`);
  }
  if (response.stop_reason === "max_tokens") {
    return failure("truncated", "出力が max_tokens で途中で切れました");
  }

  const text = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim();
  if (text === "") {
    return failure("invalid_output", `応答に本文がありません（stop_reason: ${response.stop_reason ?? "null"}）`);
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return failure("invalid_output", "応答が JSON として読めません");
  }

  const parsed = classificationOutputSchema.safeParse(json);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "(root)")))].join(", ");
    return failure("invalid_output", `応答の形式が想定と違います（${fields}）`);
  }

  const { category, confidence, reason } = parsed.data;
  return {
    ok: true,
    category,
    confidence,
    reason,
    needsReview: confidence < REVIEW_CONFIDENCE_THRESHOLD,
    model: response.model,
    usage: {
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    },
  };
}

/** 問い合わせを分類する。例外は投げず、失敗も結果として返す */
export async function classifyInquiry(
  inquiry: InquiryForPrompt,
  options: ClassifyOptions,
): Promise<ClassificationResult> {
  let response: BetaMessage;
  try {
    response = await options.transport(buildClassifyParams(inquiry, options.model));
  } catch (error) {
    return toFailure(error);
  }
  return interpretResponse(response);
}
