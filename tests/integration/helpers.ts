/**
 * ローカル通しテストの共通部品。
 *
 * 本物: ローカルの Supabase（Docker / Colima）、アプリのコード一式、pg_cron・pg_net
 * 偽物: Claude・Slack・LINE・Gmail API（fetch を差し替えて受け止める。想定外の宛先への通信はテストを失敗させる）
 *
 * ローカルの Supabase の API キー（ローカル専用の既定値）は Kong の設定から実行時に読み、表示しない。
 */
import { execFileSync } from "node:child_process";
import { vi } from "vitest";
import { loadFixtureInquiries, type FixtureInquiry } from "../fixtures/inquiries.js";

export const DB_CONTAINER = "supabase_db_case5-multichannel-notification";
const KONG_CONTAINER = "supabase_kong_case5-multichannel-notification";
export const LOCAL_API_URL = "http://127.0.0.1:54321";
const LOCAL_API_HOST = "127.0.0.1:54321";

// ---------------------------------------------------------------------------
// ローカルの Supabase
// ---------------------------------------------------------------------------

export function readLocalKeys(): { readonly secret: string; readonly publishable: string } {
  const config = execFileSync("docker", ["exec", KONG_CONTAINER, "cat", "/home/kong/kong.yml"], { encoding: "utf8" });
  const secret = /sb_secret_[A-Za-z0-9_-]+/.exec(config)?.[0];
  const publishable = /sb_publishable_[A-Za-z0-9_-]+/.exec(config)?.[0];
  if (!secret || !publishable) throw new Error("ローカルの Supabase の API キーを読み取れませんでした（npm run db:start:api で起動してください）");
  return { secret, publishable };
}

/** データベースのコンテナで SQL を実行する（テストの準備・確認・時刻の操作に使う） */
export function sql(query: string): string {
  return execFileSync("docker", ["exec", "-i", DB_CONTAINER, "psql", "-U", "postgres", "-At", "-F", "|", "-v", "ON_ERROR_STOP=1", "-c", query], {
    encoding: "utf8",
  }).trim();
}

export function sqlRows(query: string): string[][] {
  const out = sql(query);
  return out === "" ? [] : out.split("\n").map((line) => line.split("|"));
}

export function resetDatabase(): void {
  sql(`
    truncate public.notifications, public.inquiries, public.gmail_sync_state cascade;
    delete from vault.secrets where name like 'case5_tick_%';
    delete from net._http_response;
  `);
  const jobs = sql("select count(*) from cron.job where jobname like 'case5-it-%'");
  if (jobs !== "0") sql("select cron.unschedule(jobname) from cron.job where jobname like 'case5-it-%'");
}

// ---------------------------------------------------------------------------
// アプリの環境変数（ローカルの Supabase と、偽物の外部サービス用のテスト値）
// ---------------------------------------------------------------------------

export const TEST_ENV = {
  ANTHROPIC_API_KEY: "test-anthropic-key-not-real",
  CLAUDE_MODEL: "claude-opus-5-5",
  CRON_TICK_SECRET: "integration-tick-secret-0123456789abcdef",
  CRON_SECRET: "integration-cron-secret-0123456789abcdef",
  LINE_CHANNEL_SECRET: "integration-line-channel-secret",
  LINE_CHANNEL_ACCESS_TOKEN: "integration-line-token",
  LINE_MANAGER_USER_ID: "Uffffffffffffffffffffffffffffffff",
  SLACK_BOT_TOKEN: "xoxb-integration-test",
  SLACK_CHANNEL_RENTAL: "CRENTAL001",
  SLACK_CHANNEL_SALE: "CSALE00001",
  SLACK_CHANNEL_VIEWING: "CVIEWING01",
  SLACK_CHANNEL_COMPLAINT: "CCOMPLAIN1",
  SLACK_CHANNEL_ALERT: "CALERT0001",
} as const;

export function stubAppEnv(keys: { readonly secret: string }): void {
  vi.stubEnv("SUPABASE_URL", LOCAL_API_URL);
  vi.stubEnv("SUPABASE_SECRET_KEY", keys.secret);
  for (const [key, value] of Object.entries(TEST_ENV)) vi.stubEnv(key, value);
  // Gmail の変数は設定しない（tick の Gmail 取りこぼし確認は飛ばす。Gmail の経路は偽の Gmail API で別に確かめる）
  for (const key of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN", "GMAIL_PUBSUB_TOPIC", "GMAIL_PUBSUB_AUDIENCE", "GMAIL_PUBSUB_SERVICE_ACCOUNT"]) {
    vi.stubEnv(key, "");
  }
}

// ---------------------------------------------------------------------------
// waitUntil（Vercel の応答後の処理）を受け止めて、テストで完了を待てるようにする
// ---------------------------------------------------------------------------

const REQUEST_CONTEXT = Symbol.for("@vercel/request-context");

export function installWaitUntil(): { flush(): Promise<void>; uninstall(): void } {
  const pending: Promise<unknown>[] = [];
  (globalThis as Record<symbol, unknown>)[REQUEST_CONTEXT] = {
    get: () => ({ waitUntil: (task: Promise<unknown>) => void pending.push(task) }),
  };
  return {
    async flush() {
      while (pending.length > 0) await Promise.allSettled(pending.splice(0));
    },
    uninstall() {
      delete (globalThis as Record<symbol, unknown>)[REQUEST_CONTEXT];
    },
  };
}

// ---------------------------------------------------------------------------
// 偽物の外部サービス（Claude・Slack・LINE）
// ---------------------------------------------------------------------------

export type SlackPost = { readonly channel: string; readonly text: string; readonly blocksJson: string };
export type LinePush = { readonly to: string; readonly text: string; readonly retryKey: string; readonly status: number };
export type ClaudeDecision =
  | { readonly kind: "ok"; readonly category: string; readonly confidence: number }
  | { readonly kind: "refusal" }
  | { readonly kind: "status"; readonly status: number };

export type FakeWorld = {
  readonly slack: SlackPost[];
  readonly line: LinePush[];
  /** Claude に送られた問い合わせ本文（分類の呼び出しごと） */
  readonly claudeBodies: string[];
  readonly unexpectedHosts: string[];
  /** 次の Slack / LINE の呼び出しで返す失敗（先頭から順に使う） */
  readonly slackFailures: { status?: number; error?: string }[];
  readonly lineFailures: number[];
  /** 問い合わせ本文から分類の結果を決める */
  decide: (body: string) => ClaudeDecision;
};

function bodyText(init: RequestInit | undefined): string {
  return typeof init?.body === "string" ? init.body : "";
}

function headerOf(init: RequestInit | undefined, name: string): string | null {
  const headers = init?.headers;
  if (!headers) return null;
  if (headers instanceof Headers) return headers.get(name);
  const entry = Object.entries(headers as Record<string, string>).find(([k]) => k.toLowerCase() === name);
  return entry ? entry[1] : null;
}

/** Claude へのリクエストから、<inquiry> タグ内の本文を取り出す */
export function extractInquiryBody(requestJson: string): string {
  const parsed = JSON.parse(requestJson) as { messages?: { content?: unknown }[] };
  const content = parsed.messages?.[0]?.content;
  const text = typeof content === "string" ? content : JSON.stringify(content);
  return /本文:\n([\s\S]*?)\n(?:（本文が長いため|<\/inquiry>)/.exec(text)?.[1] ?? "";
}

export function installFakeWorld(decide: FakeWorld["decide"]): FakeWorld {
  const realFetch = globalThis.fetch.bind(globalThis);
  const acceptedLineKeys = new Map<string, string>();
  let seq = 0;
  const world: FakeWorld = { slack: [], line: [], claudeBodies: [], unexpectedHosts: [], slackFailures: [], lineFailures: [], decide };

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const effectiveInit: RequestInit | undefined =
      input instanceof Request ? { method: input.method, headers: input.headers, body: await input.clone().text() } : init;

    // ローカルの Supabase は本物に通す
    if (url.host === LOCAL_API_HOST) return realFetch(input, init);

    if (url.hostname === "slack.com" && url.pathname === "/api/chat.postMessage") {
      const body = JSON.parse(bodyText(effectiveInit)) as { channel: string; text: string; blocks: unknown };
      const failure = world.slackFailures.shift();
      if (failure?.status) return new Response("", { status: failure.status });
      if (failure?.error) return Response.json({ ok: false, error: failure.error });
      world.slack.push({ channel: body.channel, text: body.text, blocksJson: JSON.stringify(body.blocks) });
      return Response.json({ ok: true, channel: body.channel, ts: `1795000000.${String(++seq).padStart(6, "0")}` });
    }

    if (url.hostname === "api.line.me" && url.pathname === "/v2/bot/message/push") {
      const retryKey = headerOf(effectiveInit, "x-line-retry-key") ?? "";
      const body = JSON.parse(bodyText(effectiveInit)) as { to: string; messages: { text: string }[] };
      const text = body.messages[0]?.text ?? "";
      // 本物の LINE と同じく、受け付け済みの再送防止キーには 409 を返す（送らない）
      const accepted = acceptedLineKeys.get(retryKey);
      if (accepted) {
        world.line.push({ to: body.to, text, retryKey, status: 409 });
        return Response.json({ message: "The retry key is already accepted" }, { status: 409, headers: { "x-line-accepted-request-id": accepted } });
      }
      const failure = world.lineFailures.shift();
      if (failure) {
        world.line.push({ to: body.to, text, retryKey, status: failure });
        return Response.json({ message: "error" }, { status: failure });
      }
      const requestId = `line-req-${++seq}`;
      acceptedLineKeys.set(retryKey, requestId);
      world.line.push({ to: body.to, text, retryKey, status: 200 });
      return Response.json({ sentMessages: [{ id: `line-msg-${seq}`, quoteToken: "q" }] });
    }

    if (url.hostname === "api.anthropic.com" && url.pathname === "/v1/messages") {
      const requestJson = bodyText(effectiveInit);
      const inquiryBody = extractInquiryBody(requestJson);
      world.claudeBodies.push(inquiryBody);
      const decision = world.decide(inquiryBody);
      const model = (JSON.parse(requestJson) as { model: string }).model;
      if (decision.kind === "status") {
        return Response.json({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, { status: decision.status });
      }
      if (decision.kind === "refusal") {
        return Response.json({
          id: `msg_${++seq}`, type: "message", role: "assistant", model, content: [],
          stop_reason: "refusal", stop_sequence: null, stop_details: { type: "refusal", category: "cyber", explanation: "test" },
          usage: { input_tokens: 800, output_tokens: 0 },
        });
      }
      return Response.json({
        id: `msg_${++seq}`, type: "message", role: "assistant", model,
        content: [{ type: "text", text: JSON.stringify({ category: decision.category, confidence: decision.confidence, reason: "テスト用の分類結果" }) }],
        stop_reason: "end_turn", stop_sequence: null, stop_details: null,
        usage: { input_tokens: 800, output_tokens: 60 },
      });
    }

    world.unexpectedHosts.push(url.hostname);
    throw new Error(`想定外の外部通信: ${url.hostname}`);
  });

  return world;
}

/** 検証用問い合わせ22件の本文から、正解の分類を返す（偽の Claude の判断に使う） */
export function fixtureDecider(overrides: Readonly<Record<string, ClaudeDecision>> = {}): FakeWorld["decide"] {
  const fixtures = loadFixtureInquiries();
  return (body) => {
    const fixture = fixtures.find((f) => f.body.trim() === body.trim());
    if (fixture && overrides[fixture.id]) return overrides[fixture.id] as ClaudeDecision;
    return { kind: "ok", category: fixture?.expected ?? "rental", confidence: 0.92 };
  };
}

export function fixtures(): FixtureInquiry[] {
  return loadFixtureInquiries();
}

// ---------------------------------------------------------------------------
// LINE の Webhook リクエスト（テスト用のチャネルシークレットで署名する）
// ---------------------------------------------------------------------------

import { createHmac } from "node:crypto";

export function signedLineRequest(events: unknown[]): Request {
  const body = JSON.stringify({ destination: "Ubot0000000000000000000000000000", events });
  const signature = createHmac("sha256", TEST_ENV.LINE_CHANNEL_SECRET).update(body).digest("base64");
  return new Request("http://localhost/api/webhooks/line", {
    method: "POST",
    headers: { "content-type": "application/json", "x-line-signature": signature },
    body,
  });
}

export function lineTextEvent(messageId: string, userId: string, text: string, timestamp = Date.now()) {
  return {
    type: "message",
    mode: "active",
    timestamp,
    webhookEventId: `evt-${messageId}`,
    deliveryContext: { isRedelivery: false },
    source: { type: "user", userId },
    replyToken: "reply-token",
    message: { type: "text", id: messageId, quoteToken: "q", text },
  };
}

/** console への出力を集める（ログに本文などが出ていないかの確認に使う） */
export function captureConsole(): { text(): string } {
  const lines: string[] = [];
  for (const method of ["log", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
  }
  return { text: () => lines.join("\n") };
}
