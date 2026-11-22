/**
 * 通しテスト: 複数の処理が同時に動いても、同じ問い合わせを二重に処理しない（ローカル）。
 *
 * 3つのワーカーを、それぞれ別の Supabase クライアント（PostgREST の別の接続）で同時に動かし、
 * claim_jobs の FOR UPDATE SKIP LOCKED が本物のデータベースで効いていることを確かめる。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServerSupabase } from "../../src/lib/db/supabase.js";
import { parseEnvWith, processingEnvSchema } from "../../src/lib/env.js";
import { silentLogger } from "../../src/lib/log.js";
import { createWorkerDeps } from "../../src/lib/pipeline/factory.js";
import { runWorker } from "../../src/lib/pipeline/worker.js";
import { createSupabaseEnqueue } from "../../src/lib/queue/enqueue.js";
import { captureConsole, installFakeWorld, LOCAL_API_URL, readLocalKeys, resetDatabase, sql, stubAppEnv, type FakeWorld } from "./helpers.js";

const COUNT = 30;
let world: FakeWorld;
let keys: ReturnType<typeof readLocalKeys>;

beforeEach(() => {
  keys = readLocalKeys();
  resetDatabase();
  stubAppEnv(keys);
  captureConsole();
  // 10件に1件をクレームにする
  world = installFakeWorld((body) => {
    const n = Number(/No\.(\d+)/.exec(body)?.[1] ?? 0);
    return { kind: "ok", category: n % 10 === 0 ? "complaint" : "rental", confidence: 0.9 };
  });
});

afterEach(() => {
  expect(world.unexpectedHosts).toEqual([]);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetDatabase();
});

describe("同時実行", () => {
  it(`3つのワーカーが同時に${COUNT}件を処理しても、分類・通知は1件につき1回だけ`, async () => {
    const enqueue = createSupabaseEnqueue(createServerSupabase({ SUPABASE_URL: LOCAL_API_URL, SUPABASE_SECRET_KEY: keys.secret }));
    for (let i = 1; i <= COUNT; i++) {
      await enqueue({ source: "line", externalId: `cc-${i}`, body: `同時実行テスト No.${i} 空室はありますか`, receivedAt: new Date(), sender: "U1" });
    }

    const env = parseEnvWith(processingEnvSchema, process.env);
    const workers = [1, 2, 3].map(() => createWorkerDeps(env, silentLogger, createServerSupabase(env)));
    const summaries = await Promise.all(workers.map((deps) => runWorker({ limit: COUNT, concurrency: 3 }, deps)));

    const claimedTotal = summaries.reduce((a, s) => a + s.claimed, 0);
    expect(claimedTotal).toBe(COUNT);
    expect(summaries.filter((s) => s.claimed > 0).length).toBeGreaterThanOrEqual(2); // 実際に複数のワーカーで分担した
    expect(sql("select count(*) from public.inquiries where status = 'notified'")).toBe(String(COUNT));
    expect(sql("select max(attempts) from public.inquiries")).toBe("1");

    // Claude・Slack・LINE の呼び出しは1件につき1回
    expect(world.claudeBodies).toHaveLength(COUNT);
    expect(new Set(world.claudeBodies).size).toBe(COUNT);
    expect(world.slack).toHaveLength(COUNT);
    expect(world.line.filter((l) => l.status === 200)).toHaveLength(COUNT / 10);
    expect(new Set(world.line.map((l) => l.retryKey)).size).toBe(COUNT / 10);
    console.info(`ワーカーごとの処理件数: ${summaries.map((s) => s.claimed).join(" / ")}`);
  });
});
