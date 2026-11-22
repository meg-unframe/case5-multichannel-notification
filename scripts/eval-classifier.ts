/**
 * 分類の評価: 検証用問い合わせ（tests/fixtures/inquiries.json）を実際の Claude API で分類し、
 * 正解率・分類ごとの結果・トークン数・概算費用を表示する。
 *
 * 使い方:
 *   npm run eval:classify                    # 実行内容の確認だけ（API は呼ばない）
 *   npm run eval:classify -- --confirm-cost  # 実際に API を呼ぶ（費用が発生する）
 *
 * 必要な環境変数: ANTHROPIC_API_KEY（.env.local から読む）、CLAUDE_MODEL（省略時 claude-opus-5-5）
 * 問い合わせ本文やAPIキーは表示しない。
 */
import { CATEGORY_LABELS, type Category } from "../src/lib/classify/categories.js";
import { classifyInquiry, type ClassificationResult } from "../src/lib/classify/classify.js";
import { createAnthropicClient, createClassifierTransport } from "../src/lib/classify/client.js";
import { EnvError, getClaudeEnv } from "../src/lib/env.js";
import { loadFixtureInquiries, type FixtureInquiry } from "../tests/fixtures/inquiries.js";

/** 1Mトークンあたりの価格（USD）。2026-11-03 時点の公開価格。変わることがあるため、正確な費用は請求画面で確認する */
const PRICES_PER_MTOK: Readonly<Record<string, { input: number; output: number }>> = {
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};
const CONCURRENCY = 3;

type Row = { readonly item: FixtureInquiry; readonly result: ClassificationResult };

async function runWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

function label(category: Category): string {
  return `${category}（${CATEGORY_LABELS[category]}）`;
}

async function main(): Promise<number> {
  const confirmed = process.argv.includes("--confirm-cost");
  const all = loadFixtureInquiries();
  // 重複ケースは本番ではデータベースで弾かれ、分類されないため評価から除く
  const targets = all.filter((item) => item.kind !== "duplicate");

  let env;
  try {
    env = getClaudeEnv();
  } catch (error) {
    if (error instanceof EnvError) {
      console.error(`${error.message}\n.env.local に案件5専用の値を設定してください。`);
      return 2;
    }
    throw error;
  }

  console.log(`モデル: ${env.CLAUDE_MODEL}`);
  console.log(`対象: ${targets.length}件（全${all.length}件のうち重複ケース${all.length - targets.length}件を除く）`);

  if (!confirmed) {
    console.log("\nAPI はまだ呼んでいません。実行すると費用が発生します。");
    console.log("実行する場合: npm run eval:classify -- --confirm-cost");
    return 0;
  }

  const transport = createClassifierTransport(createAnthropicClient(env));
  const started = Date.now();
  const rows: Row[] = await runWithConcurrency(targets, CONCURRENCY, async (item) => ({
    item,
    result: await classifyInquiry(
      { source: item.source, subject: item.subject, body: item.body },
      { transport, model: env.CLAUDE_MODEL },
    ),
  }));
  const elapsedSec = (Date.now() - started) / 1000;

  console.log("\nID   送信元  正解              結果              確信度  判定");
  let correct = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  const models = new Set<string>();
  for (const { item, result } of rows) {
    if (result.ok) {
      const hit = result.category === item.expected;
      if (hit) correct++;
      inputTokens += result.usage.inputTokens;
      outputTokens += result.usage.outputTokens;
      models.add(result.model);
      const flags = [hit ? "OK" : "NG", result.needsReview ? "要確認" : "", result.model !== env.CLAUDE_MODEL ? `fallback:${result.model}` : ""]
        .filter(Boolean)
        .join(" ");
      console.log(
        `${item.id}  ${item.source.padEnd(6)}  ${label(item.expected).padEnd(14)}  ${label(result.category).padEnd(14)}  ${result.confidence.toFixed(2).padStart(5)}  ${flags}`,
      );
    } else {
      console.log(`${item.id}  ${item.source.padEnd(6)}  ${label(item.expected).padEnd(14)}  失敗（${result.kind}）: ${result.message}`);
    }
  }

  console.log(`\n正解率: ${correct}/${rows.length}（${((correct / rows.length) * 100).toFixed(1)}%）`);
  const failures = rows.filter((r) => !r.result.ok).length;
  if (failures > 0) console.log(`API 呼び出しの失敗: ${failures}件`);
  console.log(`所要時間: ${elapsedSec.toFixed(1)}秒（同時実行 ${CONCURRENCY}）`);
  console.log(`トークン: 入力 ${inputTokens} / 出力 ${outputTokens}（出力には thinking を含む）`);
  console.log(`応答したモデル: ${[...models].join(", ") || "なし"}`);

  const price = PRICES_PER_MTOK[env.CLAUDE_MODEL];
  if (price) {
    const usd = (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
    console.log(`概算費用: $${usd.toFixed(4)}（${env.CLAUDE_MODEL} の公開価格で計算。fallback 分は含めた概算）`);
  }

  return correct === rows.length ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error("評価スクリプトが想定外のエラーで終了しました:", error instanceof Error ? error.name : "unknown");
    process.exitCode = 1;
  },
);
