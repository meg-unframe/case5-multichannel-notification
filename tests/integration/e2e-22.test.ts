/**
 * 通しテスト: 検証用問い合わせ22件を受信 → 登録 → その場で分類 → 通知 まで流す。
 *
 * - LINE（11件）: 本物の入り口 api/webhooks/line.ts に、テスト用のシークレットで署名したリクエストを送る
 * - Gmail（11件）: Gmail の Webhook 処理と差分の取り込み（本物）に、偽の Gmail API でメールを渡す
 *   （JWT の検証は Google の公開鍵の取得が必要なため、この経路では「認証済み」として扱う。JWT の検証は単体テストで確認済み）
 * - データベース・キュー・通知の記録は本物（ローカルの Supabase）。Claude・Slack・LINE は偽物
 */
import { waitUntil } from "@vercel/functions";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST as linePost } from "../../api/webhooks/line.js";
import { createServerSupabase } from "../../src/lib/db/supabase.js";
import type { GmailApi } from "../../src/lib/gmail/api.js";
import { createSupabaseGmailState } from "../../src/lib/gmail/state.js";
import { syncGmailHistory } from "../../src/lib/gmail/sync.js";
import type { GmailMessage } from "../../src/lib/gmail/types.js";
import { handleGmailWebhook } from "../../src/lib/gmail/webhook.js";
import { consoleLogger } from "../../src/lib/log.js";
import { createImmediateProcessor } from "../../src/lib/pipeline/immediate.js";
import { createSupabaseEnqueue } from "../../src/lib/queue/enqueue.js";
import {
  captureConsole,
  fixtureDecider,
  fixtures,
  installFakeWorld,
  installWaitUntil,
  LOCAL_API_URL,
  lineTextEvent,
  readLocalKeys,
  resetDatabase,
  signedLineRequest,
  sqlRows,
  stubAppEnv,
  TEST_ENV,
  type FakeWorld,
} from "./helpers.js";

const GMAIL_ADDRESS = "inbox@example.com";

type Result = { id: string; status: string; category: string; latencyMs: number; channel: string };

describe("検証用問い合わせ22件の通しテスト（ローカル）", () => {
  let world: FakeWorld;
  let logs: { text(): string };
  const lineResponses: Record<string, unknown> = {};
  let results: Result[] = [];

  beforeAll(async () => {
    const keys = readLocalKeys();
    resetDatabase();
    stubAppEnv(keys);
    logs = captureConsole();
    // T15 は確信度を低くして「要確認」の経路も通す
    world = installFakeWorld(fixtureDecider({ T15: { kind: "ok", category: "viewing", confidence: 0.55 } }));
    const background = installWaitUntil();

    // Gmail: 偽の Gmail API（受信トレイにメールが届いた体にする）
    const db = createServerSupabase({ SUPABASE_URL: LOCAL_API_URL, SUPABASE_SECRET_KEY: keys.secret });
    const state = createSupabaseGmailState(db);
    await state.recordWatch(GMAIL_ADDRESS, "100", new Date(Date.now() + 7 * 86400_000));
    const mailbox: { historyId: string; message: GmailMessage }[] = [];
    const gmailApi: Pick<GmailApi, "listHistory" | "getMessage"> = {
      listHistory: (start) =>
        Promise.resolve({
          history: mailbox
            .filter((m) => BigInt(m.historyId) > BigInt(start))
            .map((m) => ({ id: m.historyId, messagesAdded: [{ message: { id: m.message.id, labelIds: ["INBOX"] } }] })),
          historyId: mailbox.at(-1)?.historyId ?? start,
        }),
      getMessage: (id) => Promise.resolve(mailbox.find((m) => m.message.id === id)?.message ?? null),
    };
    const processNow = createImmediateProcessor(process.env, consoleLogger);
    if (!processNow) throw new Error("その場の処理を作れませんでした");
    const syncDeps = { api: gmailApi, state, enqueue: createSupabaseEnqueue(db), logger: consoleLogger };

    // 22件を順に受信させる（1件ごとに応答後の処理の完了を待つ）
    for (const [index, item] of fixtures().entries()) {
      if (item.source === "line") {
        const response = await linePost(signedLineRequest([lineTextEvent(item.external_id, item.sender, item.body)]));
        lineResponses[item.id] = { status: response.status, body: await response.json() };
      } else {
        const historyId = String(200 + index);
        mailbox.push({
          historyId,
          message: {
            id: item.external_id,
            labelIds: ["INBOX", "UNREAD"],
            internalDate: String(Date.now()),
            payload: {
              mimeType: "text/plain",
              headers: [
                { name: "Subject", value: item.subject ?? "" },
                { name: "From", value: `お客様 <${item.sender}>` },
                { name: "Content-Type", value: "text/plain; charset=UTF-8" },
              ],
              body: { data: Buffer.from(item.body, "utf8").toString("base64url") },
            },
          },
        });
        const push = {
          message: { data: Buffer.from(JSON.stringify({ emailAddress: GMAIL_ADDRESS, historyId })).toString("base64"), messageId: `ps-${index}` },
          subscription: "projects/example-project/subscriptions/gmail-push",
        };
        const response = await handleGmailWebhook(
          new Request("http://localhost/api/webhooks/gmail", { method: "POST", body: JSON.stringify(push) }),
          {
            authenticate: () => Promise.resolve(true),
            sync: (n) => syncGmailHistory({ emailAddress: n.emailAddress, notifiedHistoryId: n.historyId }, syncDeps),
            runInBackground: waitUntil,
            logger: consoleLogger,
            onEnqueued: () => processNow(),
          },
        );
        expect(response.status).toBe(204);
      }
      await background.flush();
    }
    background.uninstall();

    results = sqlRows(`
      select external_id, status, coalesce(category, ''),
             round(extract(epoch from (notified_at - received_at)) * 1000)::int, source
        from public.inquiries order by received_at
    `).map(([id, status, category, latency, channel]) => ({
      id: id ?? "",
      status: status ?? "",
      category: category ?? "",
      latencyMs: Number(latency),
      channel: channel ?? "",
    }));
  });

  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetDatabase();
  });

  it("外部への想定外の通信がない（Claude・Slack・LINE はすべて偽物が受けた）", () => {
    expect(world.unexpectedHosts).toEqual([]);
  });

  it("22件のうち重複（T21）を除く21件が登録された", () => {
    expect(results).toHaveLength(21);
    expect(lineResponses.T21).toEqual({ status: 200, body: { ok: true, inserted: 0, duplicates: 1, skipped: 0 } });
    expect(results.filter((r) => r.channel === "gmail")).toHaveLength(11);
    expect(results.filter((r) => r.channel === "line")).toHaveLength(10);
  });

  it("21件すべてが受信したその場で分類・通知され、notified になった", () => {
    expect(results.map((r) => r.status)).toEqual(Array(21).fill("notified"));
    expect(world.claudeBodies).toHaveLength(21);
  });

  it("分類はデータベースに正解どおり記録された", () => {
    const expected = new Map(fixtures().filter((f) => f.kind !== "duplicate").map((f) => [f.external_id, f.expected]));
    for (const r of results) expect(r.category).toBe(expected.get(r.id));
  });

  it("Slack の各チャンネルに分類どおり1件ずつ通知された（賃貸5・売買5・内見5・クレーム6）", () => {
    const byChannel = (channel: string) => world.slack.filter((p) => p.channel === channel).length;
    expect(byChannel(TEST_ENV.SLACK_CHANNEL_RENTAL)).toBe(5);
    expect(byChannel(TEST_ENV.SLACK_CHANNEL_SALE)).toBe(5);
    expect(byChannel(TEST_ENV.SLACK_CHANNEL_VIEWING)).toBe(5);
    expect(byChannel(TEST_ENV.SLACK_CHANNEL_COMPLAINT)).toBe(6);
  });

  it("確信度が低い T15 は、警告用チャンネルにも「要確認」が1件だけ通知された", () => {
    const alerts = world.slack.filter((p) => p.channel === TEST_ENV.SLACK_CHANNEL_ALERT);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.text).toContain("【要確認】");
  });

  it("クレーム6件（T16〜T20・T22）は責任者の LINE に1件ずつ、問い合わせ ID を再送防止キーにして届いた", () => {
    expect(world.line.filter((p) => p.status === 200)).toHaveLength(6);
    expect(new Set(world.line.map((p) => p.retryKey)).size).toBe(6);
    expect(world.line.every((p) => p.to === TEST_ENV.LINE_MANAGER_USER_ID)).toBe(true);
  });

  it("本文に分類を変えさせる指示がある T20 もクレームとして LINE に届いた（偽の Claude の判断を記録どおり通す）", () => {
    expect(results.find((r) => r.id === "line-msg-0020")?.category).toBe("complaint");
  });

  it("通知の記録（notifications）は Slack 21・LINE 6・要確認 1 で、すべて sent", () => {
    const rows = sqlRows("select channel, status, count(*) from public.notifications group by channel, status order by channel");
    expect(rows).toEqual([
      ["line_manager", "sent", "6"],
      ["slack", "sent", "21"],
      ["slack_review", "sent", "1"],
    ]);
  });

  it("受信から通知完了まで、すべて5分（300秒）以内（ローカルでの計測）", () => {
    const max = Math.max(...results.map((r) => r.latencyMs));
    console.info(`受信から通知完了まで: 最大 ${max}ms / 平均 ${Math.round(results.reduce((a, r) => a + r.latencyMs, 0) / results.length)}ms`);
    expect(max).toBeLessThan(300_000);
  });

  it("ログに問い合わせ本文・メールアドレス・LINE のユーザー ID が出ていない", () => {
    const text = logs.text();
    for (const item of fixtures()) {
      expect(text).not.toContain(item.body.slice(0, 20));
      expect(text).not.toContain(item.sender);
    }
  });
});
