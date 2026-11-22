import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../log.js";
import type { GmailSyncResult } from "./sync.js";
import { handleGmailWebhook, type GmailWebhookDeps } from "./webhook.js";

const pushBody = (data: unknown) => ({
  message: { data: Buffer.from(JSON.stringify(data)).toString("base64"), messageId: "pubsub-1" },
  subscription: "projects/example-project/subscriptions/gmail-push",
});

function request(body: unknown, authorization: string | null = "Bearer a.b.c", method = "POST") {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authorization) headers.authorization = authorization;
  return new Request("https://example.com/api/webhooks/gmail", method === "GET" ? { method } : { method, headers, body: JSON.stringify(body) });
}

const okResult: GmailSyncResult = {
  status: "synced",
  found: 1,
  inserted: 1,
  duplicates: 0,
  missing: 0,
  skippedNotInbox: 0,
  insertedIds: ["inq-1"],
  historyId: "200",
  capped: false,
};

function setup(overrides: Partial<GmailWebhookDeps> = {}) {
  const background: Promise<unknown>[] = [];
  const deps = {
    authenticate: vi.fn(() => Promise.resolve(true)),
    sync: vi.fn<GmailWebhookDeps["sync"]>(() => Promise.resolve(okResult)),
    runInBackground: vi.fn((task: Promise<unknown>) => {
      background.push(task);
    }),
    logger: vi.fn<Logger>(),
    onEnqueued: vi.fn(),
    ...overrides,
  };
  return { deps, flush: () => Promise.all(background) };
}

describe("handleGmailWebhook", () => {
  it("認証済みの通知なら 204 を返し、取り込みは応答後に行う", async () => {
    const { deps, flush } = setup();
    const response = await handleGmailWebhook(request(pushBody({ emailAddress: "inbox@example.com", historyId: 200 })), deps);
    expect(response.status).toBe(204);
    expect(deps.runInBackground).toHaveBeenCalledTimes(1);
    await flush();
    expect(deps.sync).toHaveBeenCalledWith({ emailAddress: "inbox@example.com", historyId: "200", pubsubMessageId: "pubsub-1" });
    expect(deps.onEnqueued).toHaveBeenCalledWith(["inq-1"]);
  });

  it("Authorization ヘッダーを検証に渡す", async () => {
    const { deps } = setup();
    await handleGmailWebhook(request(pushBody({ emailAddress: "inbox@example.com", historyId: 1 }), "Bearer x.y.z"), deps);
    expect(deps.authenticate).toHaveBeenCalledWith("Bearer x.y.z");
  });

  it("認証に失敗したら 401 で、取り込まない", async () => {
    const { deps } = setup({ authenticate: vi.fn(() => Promise.resolve(false)) });
    const response = await handleGmailWebhook(request(pushBody({ emailAddress: "inbox@example.com", historyId: 1 })), deps);
    expect(response.status).toBe(401);
    expect(deps.sync).not.toHaveBeenCalled();
    expect(deps.runInBackground).not.toHaveBeenCalled();
  });

  it("認証済みだが中身が読めない通知は 204（再送させない）で、取り込まない", async () => {
    const { deps } = setup();
    const response = await handleGmailWebhook(request({ message: { data: "!!!" } }), deps);
    expect(response.status).toBe(204);
    expect(deps.sync).not.toHaveBeenCalled();
    expect(deps.logger).toHaveBeenCalledWith("warn", "gmail_webhook_invalid_payload");
  });

  it("取り込みに失敗してもエラーを記録するだけ（応答は 204 のまま）", async () => {
    const { deps, flush } = setup({ sync: vi.fn(() => Promise.reject(new Error("gmail down"))) });
    const response = await handleGmailWebhook(request(pushBody({ emailAddress: "inbox@example.com", historyId: 5 })), deps);
    expect(response.status).toBe(204);
    await flush();
    expect(deps.logger).toHaveBeenCalledWith("error", "gmail_webhook_sync_failed", { error: "Error", historyId: "5" });
    expect(deps.onEnqueued).not.toHaveBeenCalled();
  });

  it("新しく登録されたものがなければ onEnqueued を呼ばない", async () => {
    const { deps, flush } = setup({ sync: vi.fn(() => Promise.resolve({ ...okResult, inserted: 0, insertedIds: [] })) });
    await handleGmailWebhook(request(pushBody({ emailAddress: "inbox@example.com", historyId: 5 })), deps);
    await flush();
    expect(deps.onEnqueued).not.toHaveBeenCalled();
  });

  it("その場の処理（onEnqueued）は応答後の処理の中で待つ", async () => {
    const order: string[] = [];
    const { deps, flush } = setup({
      onEnqueued: vi.fn(async () => {
        await Promise.resolve();
        order.push("processed");
      }),
    });
    await handleGmailWebhook(request(pushBody({ emailAddress: "inbox@example.com", historyId: 5 })), deps);
    await flush();
    order.push("background_done");
    expect(order).toEqual(["processed", "background_done"]);
  });

  it("その場の処理が失敗してもエラーを記録するだけ（毎分の tick が拾い直す）", async () => {
    const { deps, flush } = setup({ onEnqueued: vi.fn(() => Promise.reject(new Error("claude down"))) });
    await handleGmailWebhook(request(pushBody({ emailAddress: "inbox@example.com", historyId: 5 })), deps);
    await flush();
    expect(deps.logger).toHaveBeenCalledWith("error", "gmail_webhook_process_failed", { error: "Error" });
  });

  it("POST 以外は 405", async () => {
    const { deps } = setup();
    expect((await handleGmailWebhook(request(null, null, "GET"), deps)).status).toBe(405);
  });
});
