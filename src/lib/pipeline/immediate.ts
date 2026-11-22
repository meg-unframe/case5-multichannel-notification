import { parseEnvWith, processingEnvSchema } from "../env.js";
import type { DbClient } from "../db/supabase.js";
import { errorName, type Logger } from "../log.js";
import { createWorkerDeps } from "./factory.js";
import { runWorker } from "./worker.js";

/**
 * Webhook を受けたその場で分類・通知するための処理を作る。
 * tick と同じ claim_jobs で確保するため、データベース側のクレーム優先・重複防止がそのまま働く。
 * 分類・通知の変数がそろっていなければ undefined を返し、毎分の tick に任せる。
 */
export function createImmediateProcessor(
  source: Readonly<Record<string, string | undefined>>,
  logger: Logger,
  db?: DbClient,
): (() => Promise<void>) | undefined {
  let deps;
  try {
    const env = parseEnvWith(processingEnvSchema, source);
    deps = createWorkerDeps(env, logger, db);
  } catch (error) {
    logger("warn", "immediate_processing_disabled", { error: errorName(error) });
    return undefined;
  }
  return async () => {
    try {
      await runWorker({}, deps);
    } catch (error) {
      // 失敗しても、毎分の tick が拾い直す
      logger("error", "immediate_processing_failed", { error: errorName(error) });
    }
  };
}
