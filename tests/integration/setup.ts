/**
 * ローカル通しテストの安全装置（各テストファイルの前に読み込まれる）。
 *
 * 1. fetch を常に包み、ローカルの Supabase（127.0.0.1:54321）以外への通信を止める。
 *    テストの偽物（installFakeWorld）はこの上に重ねるため、偽物が外れても本物の外部サービスには届かない。
 * 2. 本物らしい Anthropic の API キーが環境変数にあれば、テストを止める。
 */
const ALLOWED_HOST = "127.0.0.1:54321";
const GUARD = Symbol.for("case5.integration.fetchGuard");

if (/^sk-ant-/.test(process.env.ANTHROPIC_API_KEY ?? "")) {
  throw new Error("本物らしい ANTHROPIC_API_KEY が環境変数にあります。通しテストでは使いません。環境変数を外してから実行してください。");
}

const globals = globalThis as typeof globalThis & { [GUARD]?: boolean };
if (!globals[GUARD]) {
  const realFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host !== ALLOWED_HOST) {
      return Promise.reject(new Error(`安全装置: 通しテストでは外部（${url.hostname}）に通信しません`));
    }
    return realFetch(input, init);
  };
  globals[GUARD] = true;
}
