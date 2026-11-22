import { describe, expect, it } from "vitest";
import { GET } from "../../api/health.js";

describe("GET /api/health", () => {
  it("200 と ok: true を返す", async () => {
    const response = GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, service: "case5-multichannel-notification" });
  });

  it("キャッシュさせない", () => {
    expect(GET().headers.get("cache-control")).toBe("no-store");
  });
});
