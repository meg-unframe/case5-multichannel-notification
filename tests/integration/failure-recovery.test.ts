/**
 * 通しテスト: 障害からの回復（ローカル）。
 *
 * 本物の入り口（api/webhooks/line.ts・api/cron/tick.ts）とローカルの Supabase を使い、
 * Claude・Slack・LINE の偽物に障害を起こさせて、再試行・警告・二重送信の防止を確かめる。
 * 「1分後の再試行」などの時間の経過は、データベースの時刻を書き換えて再現する。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as tickPost } from "../../api/cron/tick.js";
import { POST as linePost } from "../../api/webhooks/line.js";
import {
  captureConsole,
  installFakeWorld,
  installWaitUntil,
  lineTextEvent,
  readLocalKeys,
  resetDatabase,
  signedLineRequest,
  sql,
  sqlRows,
  stubAppEnv,
  TEST_ENV,
  type ClaudeDecision,
  type FakeWorld,
} from "./helpers.js";

const USER = "U0123456789abcdef0123456789abcdef";
let world: FakeWorld;
let background: ReturnType<typeof installWaitUntil>;
let decisions: Record<string, ClaudeDecision[]>;

/** 本文ごとに、Claude の偽物が返す結果を順に決める（尽きたら最後の結果を使い続ける） */
function decide(body: string): ClaudeDecision {
  const queue = decisions[body];
  if (!queue || queue.length === 0) return { kind: "ok", category: "rental", confidence: 0.9 };
  return queue.length > 1 ? (queue.shift() as ClaudeDecision) : (queue[0] as ClaudeDecision);
}

async function receiveLine(messageId: string, text: string, timestamp?: number): Promise<void> {
  const response = await linePost(signedLineRequest([lineTextEvent(messageId, USER, text, timestamp)]));
  expect(response.status).toBe(200);
  await background.flush();
}

async function tick(): Promise<void> {
  const response = await tickPost(
    new Request("http://localhost/api/cron/tick", { method: "POST", headers: { authorization: `Bearer ${TEST_ENV.CRON_TICK_SECRET}` } }),
  );
  expect(response.status).toBe(202);
  await background.flush();
}

/** 再試行の待ち時間が過ぎた体にする */
function passRetryWait(): void {
  sql("update public.inquiries set next_attempt_at = now() - interval '1 second' where status = 'failed'");
}

function inquiry(externalId: string): { status: string; attempts: number; category: string; lastError: string } {
  const [row] = sqlRows(`select status, attempts, coalesce(category, ''), coalesce(last_error, '') from public.inquiries where external_id = '${externalId}'`);
  return { status: row?.[0] ?? "", attempts: Number(row?.[1]), category: row?.[2] ?? "", lastError: row?.[3] ?? "" };
}

beforeEach(() => {
  const keys = readLocalKeys();
  resetDatabase();
  stubAppEnv(keys);
  captureConsole();
  decisions = {};
  world = installFakeWorld(decide);
  background = installWaitUntil();
});

afterEach(() => {
  background.uninstall();
  expect(world.unexpectedHosts).toEqual([]);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetDatabase();
});

describe("障害からの回復", () => {
  it("LINE の緊急通知が 500 で失敗 → Slack は送信済み → 1分後の tick で LINE だけ再送して notified", async () => {
    decisions["騒音がひどいです"] = [{ kind: "ok", category: "complaint", confidence: 0.95 }];
    world.lineFailures.push(500);
    await receiveLine("r-1", "騒音がひどいです");

    expect(inquiry("r-1")).toMatchObject({ status: "failed", attempts: 1, category: "complaint", lastError: "notify:line_manager:http_500" });
    expect(world.slack).toHaveLength(1);

    passRetryWait();
    await tick();

    expect(inquiry("r-1").status).toBe("notified");
    expect(world.claudeBodies).toHaveLength(1); // 分類済みの結果を使い、分類し直さない
    expect(world.slack).toHaveLength(1); // Slack は送信済みなので二度送らない
    expect(world.line.map((l) => l.status)).toEqual([500, 200]);
    expect(new Set(world.line.map((l) => l.retryKey)).size).toBe(1); // 同じ再送防止キー
  });

  it("Claude の過負荷（529）で分類に失敗 → 再試行の tick で分類・通知して notified", async () => {
    // SDK の自動再試行（1回）も失敗させるため、529 を2回返す
    decisions["初期費用を教えてください"] = [
      { kind: "status", status: 529 },
      { kind: "status", status: 529 },
      { kind: "ok", category: "rental", confidence: 0.9 },
    ];
    await receiveLine("r-2", "初期費用を教えてください");
    expect(inquiry("r-2")).toMatchObject({ status: "failed", lastError: "classify:retryable:529" });
    expect(world.slack).toHaveLength(0);

    passRetryWait();
    await tick();
    expect(inquiry("r-2")).toMatchObject({ status: "notified", category: "rental" });
    expect(world.slack.map((p) => p.channel)).toEqual([TEST_ENV.SLACK_CHANNEL_RENTAL]);
  });

  it("分類を拒否（refusal）→ 再試行せず dead にして「分類できなかった」警告を1回だけ送る", async () => {
    decisions["拒否される問い合わせ"] = [{ kind: "refusal" }];
    await receiveLine("r-3", "拒否される問い合わせ");

    expect(inquiry("r-3")).toMatchObject({ status: "dead", lastError: "classify:refusal" });
    const alerts = world.slack.filter((p) => p.channel === TEST_ENV.SLACK_CHANNEL_ALERT);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.text).toContain("自動で分類できなかった");

    // 3分を過ぎた後の tick でも、警告を重ねて送らない
    sql("update public.inquiries set received_at = now() - interval '4 minutes' where external_id = 'r-3'");
    await tick();
    expect(world.slack.filter((p) => p.channel === TEST_ENV.SLACK_CHANNEL_ALERT)).toHaveLength(1);
    expect(world.claudeBodies).toHaveLength(1);
  });

  it("LINE が止まり続けるクレーム → 3分を過ぎたら警告 → 上限5回で dead（警告は1回だけ）", async () => {
    decisions["給湯器が壊れました"] = [{ kind: "ok", category: "complaint", confidence: 0.95 }];
    world.lineFailures.push(500, 500, 500, 500, 500);
    await receiveLine("r-4", "給湯器が壊れました");
    expect(inquiry("r-4")).toMatchObject({ status: "failed", attempts: 1 });

    // 受信から4分たった体にする → tick で再試行（2回目）と、未通知の警告
    sql("update public.inquiries set received_at = now() - interval '4 minutes' where external_id = 'r-4'");
    passRetryWait();
    await tick();
    expect(inquiry("r-4")).toMatchObject({ status: "failed", attempts: 2 });
    let alerts = world.slack.filter((p) => p.channel === TEST_ENV.SLACK_CHANNEL_ALERT);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.text).toContain("3分を過ぎても通知できていない");

    // 3〜5回目
    for (let i = 3; i <= 5; i++) {
      passRetryWait();
      await tick();
    }
    expect(inquiry("r-4")).toMatchObject({ status: "dead", attempts: 5 });
    alerts = world.slack.filter((p) => p.channel === TEST_ENV.SLACK_CHANNEL_ALERT);
    expect(alerts).toHaveLength(1); // dead になっても警告は重ねない
    expect(world.slack.filter((p) => p.channel === TEST_ENV.SLACK_CHANNEL_COMPLAINT)).toHaveLength(1); // Slack は1回だけ
    expect(world.line.filter((l) => l.status === 500)).toHaveLength(5);
  });

  it("受信から3分を過ぎたクレームは、再試行の待ち時間（4分）を無視して tick で取り直す", async () => {
    decisions["退去費用に納得できません"] = [{ kind: "ok", category: "complaint", confidence: 0.95 }];
    world.lineFailures.push(500);
    await receiveLine("r-5", "退去費用に納得できません");
    // 修正前の間隔で「次は4分後」と記録されたまま、受信から3分20秒・前回の失敗から90秒たった状態にする
    // （updated_at を指定するため、この更新だけトリガーを止める）
    sql(`set session_replication_role = replica;
         update public.inquiries set attempts = 3, next_attempt_at = now() + interval '4 minutes',
           received_at = now() - interval '200 seconds', updated_at = now() - interval '90 seconds' where external_id = 'r-5'`);
    await tick();
    expect(inquiry("r-5").status).toBe("notified");
  });

  it("失敗した直後のクレームは、受信から3分を過ぎていても同じ tick の中で連続して再試行しない（不具合の再発防止）", async () => {
    decisions["鍵が壊れて家に入れません"] = [{ kind: "ok", category: "complaint", confidence: 0.95 }];
    world.lineFailures.push(500, 500, 500, 500, 500);
    await receiveLine("r-8", "鍵が壊れて家に入れません");
    sql("update public.inquiries set received_at = now() - interval '4 minutes' where external_id = 'r-8'");
    passRetryWait();
    await tick();
    // 1回の tick で再試行は1回だけ（修正前は5回連続で dead になっていた）
    expect(inquiry("r-8")).toMatchObject({ status: "failed", attempts: 2 });
    expect(world.line.filter((l) => l.status === 500)).toHaveLength(2);
    // クレームの次の再試行は1分後
    expect(sql("select extract(epoch from (next_attempt_at - now()))::int between 55 and 60 from public.inquiries where external_id = 'r-8'")).toBe("t");
  });

  it("同じ LINE メッセージが再送されても、登録・分類・通知は1回だけ", async () => {
    decisions["ペット可ですか"] = [{ kind: "ok", category: "rental", confidence: 0.9 }];
    await receiveLine("r-6", "ペット可ですか");
    await receiveLine("r-6", "ペット可ですか");
    await tick();
    expect(sql("select count(*) from public.inquiries")).toBe("1");
    expect(world.claudeBodies).toHaveLength(1);
    expect(world.slack).toHaveLength(1);
  });

  it("Slack のチャンネル設定の誤り（channel_not_found）は再試行に回り、直れば notified", async () => {
    world.slackFailures.push({ error: "channel_not_found" });
    await receiveLine("r-7", "更新料はいくらですか");
    expect(inquiry("r-7")).toMatchObject({ status: "failed", lastError: "notify:slack:channel_not_found" });
    passRetryWait();
    await tick();
    expect(inquiry("r-7").status).toBe("notified");
  });
});
