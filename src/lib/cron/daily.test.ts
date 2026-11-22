import { describe, expect, it, vi } from "vitest";
import { GmailApiError } from "../gmail/api.js";
import type { Logger } from "../log.js";
import { handleDaily, type DailyDeps } from "./daily.js";

const SECRET = "c".repeat(40);
const expiration = new Date("2026-11-28T18:00:00Z");

function setup(renewWatch: DailyDeps["renewWatch"] = () => Promise.resolve({ expiration })) {
  const deps = { secret: SECRET, renewWatch: vi.fn(renewWatch), logger: vi.fn<Logger>() };
  return deps;
}
const request = (authorization: string | null, method = "GET") =>
  new Request("https://example.com/api/cron/daily", { method, ...(authorization ? { headers: { authorization } } : {}) });

describe("handleDaily", () => {
  it("Vercel Cron の秘密トークンが正しければ watch を更新し、有効期限を返す", async () => {
    const deps = setup();
    const response = await handleDaily(request(`Bearer ${SECRET}`), deps);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, gmailWatchExpiration: "2026-11-28T18:00:00.000Z" });
    expect(deps.renewWatch).toHaveBeenCalledTimes(1);
  });

  it("秘密トークンが違えば 401 で、何もしない", async () => {
    const deps = setup();
    expect((await handleDaily(request("Bearer wrong"), deps)).status).toBe(401);
    expect(deps.renewWatch).not.toHaveBeenCalled();
  });

  it("watch の更新に失敗したら 500（理由はログにだけ残す）", async () => {
    const deps = setup(() => Promise.reject(new GmailApiError(403, "forbidden")));
    const response = await handleDaily(request(`Bearer ${SECRET}`), deps);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ ok: false, error: "gmail_watch_failed" });
    expect(deps.logger).toHaveBeenCalledWith("error", "daily_gmail_watch_failed", { error: "GmailApiError", status: 403 });
  });

  it("GET 以外は 405", async () => {
    expect((await handleDaily(request(`Bearer ${SECRET}`, "POST"), setup())).status).toBe(405);
  });
});
