import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../log.js";
import type { EnqueueFn } from "../queue/enqueue.js";
import { handleLineWebhook } from "./webhook.js";

const secret = "test-channel-secret";

function textEvent(id: string, text: string) {
  return {
    type: "message",
    mode: "active",
    timestamp: 1795000000000,
    source: { type: "user", userId: "U0123456789abcdef0123456789abcdef" },
    message: { type: "text", id, text },
    deliveryContext: { isRedelivery: false },
  };
}

function lineRequest(payload: unknown, options: { signature?: string | null; method?: string } = {}) {
  const body = JSON.stringify(payload);
  const signature =
    options.signature === undefined ? createHmac("sha256", secret).update(body).digest("base64") : options.signature;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (signature !== null) headers["x-line-signature"] = signature;
  const method = options.method ?? "POST";
  return new Request("https://example.com/api/webhooks/line", method === "GET" ? { method } : { method, body, headers });
}

function setup(enqueueImpl?: EnqueueFn) {
  let n = 0;
  const enqueue = vi.fn<EnqueueFn>(enqueueImpl ?? (() => Promise.resolve({ inquiryId: `id-${++n}`, inserted: true })));
  const logger = vi.fn<Logger>();
  const onEnqueued = vi.fn();
  return { enqueue, logger, onEnqueued, deps: { channelSecret: secret, enqueue, logger, onEnqueued } };
}

describe("handleLineWebhook", () => {
  it("正しい署名のテキストメッセージを登録して 200", async () => {
    const { deps, enqueue, onEnqueued } = setup();
    const response = await handleLineWebhook(lineRequest({ events: [textEvent("m-1", "空室はありますか")] }), deps);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, inserted: 1, duplicates: 0, skipped: 0 });
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({ source: "line", externalId: "m-1", body: "空室はありますか" }));
    expect(onEnqueued).toHaveBeenCalledWith(["id-1"]);
  });

  it("署名がなければ 401 で、登録しない", async () => {
    const { deps, enqueue } = setup();
    const response = await handleLineWebhook(lineRequest({ events: [textEvent("m-1", "x")] }, { signature: null }), deps);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false, error: "unauthorized" });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("署名が違えば 401", async () => {
    const { deps, enqueue } = setup();
    const wrong = createHmac("sha256", "other").update("x").digest("base64");
    const response = await handleLineWebhook(lineRequest({ events: [textEvent("m-1", "x")] }, { signature: wrong }), deps);
    expect(response.status).toBe(401);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("Webhook URL の検証（events が空）は 200", async () => {
    const { deps, enqueue, onEnqueued } = setup();
    const response = await handleLineWebhook(lineRequest({ destination: "Ubot", events: [] }), deps);
    expect(response.status).toBe(200);
    expect(enqueue).not.toHaveBeenCalled();
    expect(onEnqueued).not.toHaveBeenCalled();
  });

  it("重複は duplicates として数え、onEnqueued には渡さない", async () => {
    const { deps, onEnqueued } = setup(() => Promise.resolve({ inquiryId: "id-dup", inserted: false }));
    const response = await handleLineWebhook(lineRequest({ events: [textEvent("m-1", "再送")] }), deps);
    expect(await response.json()).toEqual({ ok: true, inserted: 0, duplicates: 1, skipped: 0 });
    expect(onEnqueued).not.toHaveBeenCalled();
  });

  it("スタンプは登録せず skipped に数える", async () => {
    const { deps, enqueue } = setup();
    const sticker = { ...textEvent("m-2", ""), message: { type: "sticker", id: "m-2" } };
    const response = await handleLineWebhook(lineRequest({ events: [sticker, textEvent("m-3", "質問です")] }), deps);
    expect(await response.json()).toEqual({ ok: true, inserted: 1, duplicates: 0, skipped: 1 });
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("登録に失敗したら 500（LINE の再送に任せる）", async () => {
    const { deps, logger } = setup(() => Promise.reject(new Error("db down: 本文を含むかもしれない")));
    const response = await handleLineWebhook(lineRequest({ events: [textEvent("m-1", "x")] }), deps);
    expect(response.status).toBe(500);
    expect(logger).toHaveBeenCalledWith("error", "line_webhook_enqueue_failed", expect.objectContaining({ error: "Error" }));
  });

  it("JSON として読めなければ 400", async () => {
    const { deps } = setup();
    const body = "{not json";
    const signature = createHmac("sha256", secret).update(body).digest("base64");
    const request = new Request("https://example.com", { method: "POST", body, headers: { "x-line-signature": signature } });
    expect((await handleLineWebhook(request, deps)).status).toBe(400);
  });

  it("POST 以外は 405", async () => {
    const { deps } = setup();
    expect((await handleLineWebhook(lineRequest({}, { method: "GET" }), deps)).status).toBe(405);
  });

  it("ログに本文と送信者を出さない", async () => {
    const { deps, logger } = setup();
    await handleLineWebhook(lineRequest({ events: [textEvent("m-1", "電話番号は090-0000-0000です")] }), deps);
    const logged = JSON.stringify(logger.mock.calls);
    expect(logged).not.toContain("090-0000-0000");
    expect(logged).not.toContain("U0123456789abcdef0123456789abcdef");
  });
});
