/**
 * 通しテスト: アクセス権限（ローカル）。
 *
 * ブラウザ用のキー（publishable = anon）では、REST API からテーブルも関数も使えないこと、
 * サーバー用のキー（secret = service_role）では使えることを、本物の PostgREST 経由で確かめる。
 * キーの値は表示しない。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOCAL_API_URL, readLocalKeys, resetDatabase, sql } from "./helpers.js";

let keys: ReturnType<typeof readLocalKeys>;
const headers = (key: string) => ({ apikey: key, "content-type": "application/json" });

beforeAll(() => {
  keys = readLocalKeys();
  resetDatabase();
  sql(`insert into public.inquiries (source, external_id, body, received_at) values ('line', 'sec-1', '個人情報を含む本文', now())`);
});

afterAll(() => {
  resetDatabase();
});

describe("REST API の権限", () => {
  it.each(["inquiries", "notifications", "gmail_sync_state"])("ブラウザ用のキーでは %s を読めない", async (table) => {
    const response = await fetch(`${LOCAL_API_URL}/rest/v1/${table}?select=*`, { headers: headers(keys.publishable) });
    expect(response.ok).toBe(false);
    expect([401, 403]).toContain(response.status);
    expect(await response.text()).not.toContain("個人情報を含む本文");
  });

  it("ブラウザ用のキーでは問い合わせを書き込めない", async () => {
    const response = await fetch(`${LOCAL_API_URL}/rest/v1/inquiries`, {
      method: "POST",
      headers: headers(keys.publishable),
      body: JSON.stringify({ source: "line", external_id: "sec-x", body: "x", received_at: new Date().toISOString() }),
    });
    expect(response.ok).toBe(false);
    expect(sql("select count(*) from public.inquiries where external_id = 'sec-x'")).toBe("0");
  });

  it.each([
    ["claim_jobs", { p_limit: 1 }],
    ["enqueue_inquiry", { p_source: "line", p_external_id: "sec-y", p_body: "x", p_received_at: new Date().toISOString() }],
    ["overdue_unnotified", { p_minutes: 0 }],
    ["invoke_tick", {}],
  ])("ブラウザ用のキーでは関数 %s を呼べない", async (fn, args) => {
    const response = await fetch(`${LOCAL_API_URL}/rest/v1/rpc/${fn}`, { method: "POST", headers: headers(keys.publishable), body: JSON.stringify(args) });
    expect(response.ok).toBe(false);
  });

  it("サーバー用のキーでは問い合わせを読める", async () => {
    const response = await fetch(`${LOCAL_API_URL}/rest/v1/inquiries?select=external_id`, { headers: headers(keys.secret) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ external_id: "sec-1" }]);
  });

  it("サーバー用のキーでも削除はできない（削除の権限を付けていない）", async () => {
    const response = await fetch(`${LOCAL_API_URL}/rest/v1/inquiries?external_id=eq.sec-1`, { method: "DELETE", headers: headers(keys.secret) });
    expect(response.ok).toBe(false);
    expect(sql("select count(*) from public.inquiries where external_id = 'sec-1'")).toBe("1");
  });

  it("サーバー用のキーでも invoke_tick は呼べない（pg_cron 専用）", async () => {
    const response = await fetch(`${LOCAL_API_URL}/rest/v1/rpc/invoke_tick`, { method: "POST", headers: headers(keys.secret), body: "{}" });
    expect(response.ok).toBe(false);
  });
});
