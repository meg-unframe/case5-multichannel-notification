import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../log.js";
import { renewGmailWatch } from "./watch.js";

describe("renewGmailWatch", () => {
  it("アカウントを確認して watch を登録し、historyId と有効期限を記録する", async () => {
    const expiration = new Date("2026-11-28T00:00:00Z");
    const api = {
      getProfile: vi.fn(() => Promise.resolve({ emailAddress: "inbox@example.com", historyId: "900" })),
      watch: vi.fn(() => Promise.resolve({ historyId: "1000", expiration })),
    };
    const store = { listEmailAddresses: vi.fn(), recordWatch: vi.fn(() => Promise.resolve()) };
    const logger = vi.fn<Logger>();

    const result = await renewGmailWatch({ api, store, logger }, "projects/example-project/topics/gmail-inbox");

    expect(api.watch).toHaveBeenCalledWith("projects/example-project/topics/gmail-inbox");
    expect(store.recordWatch).toHaveBeenCalledWith("inbox@example.com", "1000", expiration);
    expect(result).toEqual({ emailAddress: "inbox@example.com", historyId: "1000", expiration });
    expect(JSON.stringify(logger.mock.calls)).not.toContain("inbox@example.com");
  });

  it("watch の登録に失敗したら記録しない", async () => {
    const api = {
      getProfile: () => Promise.resolve({ emailAddress: "inbox@example.com", historyId: "900" }),
      watch: () => Promise.reject(new Error("forbidden")),
    };
    const store = { listEmailAddresses: vi.fn(), recordWatch: vi.fn() };
    await expect(renewGmailWatch({ api, store, logger: vi.fn<Logger>() }, "projects/p/topics/t")).rejects.toThrow("forbidden");
    expect(store.recordWatch).not.toHaveBeenCalled();
  });
});
