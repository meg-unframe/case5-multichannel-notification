/**
 * 通しテスト: pg_cron → pg_net → tick（ローカル）。
 *
 * テストの中で、本物の入り口 api/cron/tick.ts を動かす HTTP サーバーを 127.0.0.1 で立て、
 * ローカルのデータベースの pg_net から host.docker.internal 経由で呼ばせる。
 * Vault にはテスト用の URL と秘密トークンだけを登録し、テストの最後に消す（外部には通信しない）。
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as tickPost } from "../../api/cron/tick.js";
import {
  captureConsole,
  installFakeWorld,
  installWaitUntil,
  LOCAL_API_URL,
  readLocalKeys,
  resetDatabase,
  sql,
  stubAppEnv,
  TEST_ENV,
  type FakeWorld,
} from "./helpers.js";
import { createServerSupabase } from "../../src/lib/db/supabase.js";
import { createSupabaseEnqueue } from "../../src/lib/queue/enqueue.js";

let server: http.Server;
let port = 0;
let world: FakeWorld;
let background: ReturnType<typeof installWaitUntil>;
const received: { status: number; error?: string }[] = [];
let enqueue: ReturnType<typeof createSupabaseEnqueue>;

async function waitFor(check: () => boolean, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await background.flush();
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  await background.flush();
  const ok = check();
  if (!ok) {
    // 失敗の原因を調べるための状態（秘密情報は含めない）
    console.info(
      JSON.stringify({
        receivedByServer: received,
        pgNetResponses: sql("select coalesce(status_code::text, '-') || ':' || timed_out || ':' || left(coalesce(error_msg, ''), 120) from net._http_response order by id"),
        queued: sql("select count(*) from net.http_request_queue"),
        inquiries: sql("select external_id || ':' || status || ':' || coalesce(last_error, '') from public.inquiries"),
      }),
    );
  }
  return ok;
}

const statusOf = (externalId: string) => sql(`select status from public.inquiries where external_id = '${externalId}'`);

beforeAll(async () => {
  const keys = readLocalKeys();
  resetDatabase();
  stubAppEnv(keys);
  captureConsole();
  world = installFakeWorld(() => ({ kind: "ok", category: "complaint", confidence: 0.95 }));
  background = installWaitUntil();
  enqueue = createSupabaseEnqueue(createServerSupabase({ SUPABASE_URL: LOCAL_API_URL, SUPABASE_SECRET_KEY: keys.secret }));

  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    req.on("end", () => {
      // 必要なヘッダーだけを渡す（host・content-length などをそのまま写すと Request の作成で失敗するため）
      const headers = new Headers();
      for (const name of ["authorization", "content-type"]) {
        const value = req.headers[name];
        if (typeof value === "string") headers.set(name, value);
      }
      Promise.resolve()
        .then(() => tickPost(new Request(`http://localhost${req.url ?? "/"}`, { method: req.method ?? "GET", headers, body: req.method === "POST" ? body : null })))
        .then(async (response) => {
          received.push({ status: response.status });
          res.writeHead(response.status, { "content-type": "application/json" });
          res.end(await response.text());
        })
        .catch((error: unknown) => {
          received.push({ status: 599, error: error instanceof Error ? error.name : "unknown" });
          res.writeHead(500);
          res.end();
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;

  // テスト用の URL と秘密トークンを Vault に登録する（テストの最後に resetDatabase で消す）
  sql(`select vault.create_secret('http://host.docker.internal:${port}/api/cron/tick', 'case5_tick_url');
       select vault.create_secret('${TEST_ENV.CRON_TICK_SECRET}', 'case5_tick_secret');`);
});

afterAll(async () => {
  background.uninstall();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetDatabase();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(world.unexpectedHosts).toEqual([]);
});

describe("pg_cron → pg_net → tick", () => {
  it("invoke_tick() で pg_net が tick を呼び、未処理のクレームが分類・通知される", async () => {
    await enqueue({ source: "line", externalId: "cron-1", body: "排水管から水漏れしています", receivedAt: new Date(), sender: "U1" });
    expect(statusOf("cron-1")).toBe("pending");

    const requestId = sql("select public.invoke_tick()");
    expect(Number(requestId)).toBeGreaterThan(0);

    expect(await waitFor(() => statusOf("cron-1") === "notified", 20_000)).toBe(true);
    expect(received.at(-1)?.status).toBe(202);
    expect(world.line.filter((l) => l.status === 200)).toHaveLength(1);
  });

  it("pg_net の応答記録には 202 が残る（tick はすぐ応答している）", async () => {
    expect(await waitFor(() => sql("select count(*) from net._http_response where status_code = 202") !== "0", 10_000)).toBe(true);
    expect(sql("select count(*) from net._http_response where timed_out")).toBe("0");
  });

  it("秘密トークンが違えば tick は 401 で、何も処理しない", async () => {
    const secretId = sql("select id from vault.secrets where name = 'case5_tick_secret'");
    sql(`select vault.update_secret('${secretId}', 'wrong-secret-0123456789abcdefghij')`);
    await enqueue({ source: "line", externalId: "cron-2", body: "エレベーターが止まっています", receivedAt: new Date(), sender: "U1" });
    sql("select public.invoke_tick()");
    expect(await waitFor(() => received.at(-1)?.status === 401, 10_000)).toBe(true);
    expect(statusOf("cron-2")).toBe("pending");
    // 正しい値に戻す
    sql(`select vault.update_secret('${secretId}', '${TEST_ENV.CRON_TICK_SECRET}')`);
  });

  it("pg_cron のジョブ（10秒ごと）からも tick が呼ばれ、未処理の問い合わせが処理される", async () => {
    sql(`select cron.schedule('case5-it-tick', '10 seconds', $$select public.invoke_tick()$$)`);
    expect(await waitFor(() => statusOf("cron-2") === "notified", 40_000)).toBe(true);
    sql("select cron.unschedule('case5-it-tick')");
    expect(sql("select count(*) from cron.job_run_details where command like '%invoke_tick%' and status = 'succeeded'")).not.toBe("0");
  }, 60_000);
});
