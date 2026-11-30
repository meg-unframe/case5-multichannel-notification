/**
 * Gmail 用のリフレッシュトークンを取得し、.env.local の GOOGLE_REFRESH_TOKEN に保存する（初回だけ使う）。
 *
 * 使い方:
 *   node --env-file-if-exists=.env.local --import tsx scripts/gmail-auth.ts                # 実行内容の確認だけ（接続しない）
 *   node --env-file-if-exists=.env.local --import tsx scripts/gmail-auth.ts --confirm      # 認可してトークンを保存する
 *   … --confirm --overwrite                                                                 # 保存済みのトークンを置き換える
 *
 * - OAuth クライアントは「デスクトップ アプリ」。リダイレクト先は 127.0.0.1 の一時的なサーバー（ポートは自動）
 * - スコープは gmail.readonly だけ。PKCE（S256）と state で、ほかからの応答を受け付けない
 * - 必要な環境変数（.env.local）: GOOGLE_CLIENT_ID・GOOGLE_CLIENT_SECRET
 * - トークン・認可コード・クライアントシークレット・メールアドレスは表示しない
 */
import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";
import { envSchema, EnvError, parseEnvWith } from "../src/lib/env.js";
import { setEnvValue } from "../src/lib/envfile.js";

const SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const ENV_FILE = path.resolve(import.meta.dirname, "..", ".env.local");
const ENV_KEY = "GOOGLE_REFRESH_TOKEN";
const TIMEOUT_MS = 5 * 60_000;

const clientEnvSchema = envSchema.pick({ GOOGLE_CLIENT_ID: true, GOOGLE_CLIENT_SECRET: true });

type Callback = { readonly code: string } | { readonly error: string };

/** 127.0.0.1 で認可の応答を1回だけ待つ */
async function startCallbackServer(expectedState: string) {
  let settle: (value: Callback) => void = () => undefined;
  const result = new Promise<Callback>((resolve) => (settle = resolve));

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    // 進捗: パスと state の一致だけを出す（クエリの値は出さない）
    console.log(`[進捗] 応答を受信: path=${url.pathname} state一致=${url.searchParams.get("state") === expectedState}`);
    if (url.pathname !== "/") {
      res.writeHead(404).end();
      return;
    }
    const finish = (status: number, message: string, value: Callback) => {
      res.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(message);
      settle(value);
    };
    if (url.searchParams.get("state") !== expectedState) {
      // ほかのタブや古い応答。結果にはせず、待ち続ける
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" }).end("この応答は受け付けられません。");
      return;
    }
    const error = url.searchParams.get("error");
    if (error) return finish(400, "認可されませんでした。ターミナルに戻ってください。", { error });
    const code = url.searchParams.get("code");
    if (!code) return finish(400, "認可コードがありません。ターミナルに戻ってください。", { error: "missing_code" });
    finish(200, "認可を受け付けました。このタブを閉じて、ターミナルに戻ってください。", { code });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { redirectUri: `http://127.0.0.1:${port}`, result, close: () => server.close() };
}

/** .env.local の1行だけを書き換える（一時ファイルに書いてから置き換える。権限は 600 を保つ） */
async function saveRefreshToken(token: string, overwrite: boolean): Promise<string> {
  const before = await readFile(ENV_FILE, "utf8");
  const updated = setEnvValue(before, ENV_KEY, token, { overwrite });
  if (!updated.ok) {
    const reasons = {
      already_set: `${ENV_KEY} はすでに設定されています。置き換える場合は --overwrite を付けてください。`,
      duplicate_key: `${ENV_KEY} の行が .env.local に2つ以上あります。1つにしてから実行してください。`,
      invalid_value: "受け取ったトークンの形式が想定と違うため、保存しませんでした。",
    } as const;
    throw new Error(reasons[updated.reason]);
  }
  const temp = `${ENV_FILE}.tmp-${randomBytes(4).toString("hex")}`;
  await writeFile(temp, updated.text, { mode: 0o600, flag: "wx" });
  await chmod(temp, 0o600);
  await rename(temp, ENV_FILE);
  return updated.action === "replaced" ? "既存の行に保存しました" : "末尾に追加しました";
}

async function main(): Promise<number> {
  const confirmed = process.argv.includes("--confirm");
  const overwrite = process.argv.includes("--overwrite");

  let env;
  try {
    env = parseEnvWith(clientEnvSchema, process.env);
  } catch (error) {
    if (error instanceof EnvError) {
      console.error(`${error.message}\n.env.local に OAuth クライアント（デスクトップ アプリ）の値を設定してください。`);
      return 2;
    }
    throw error;
  }

  const current = (await readFile(ENV_FILE, "utf8")).split("\n").find((line) => line.startsWith(`${ENV_KEY}=`));
  const alreadySet = (current?.slice(ENV_KEY.length + 1).trim() ?? "") !== "";

  console.log("実行内容:");
  console.log(`- スコープ: ${SCOPE}（読み取りだけ）`);
  console.log("- 127.0.0.1 で一時的に応答を待ち、ブラウザで表示する Google の画面で認可します（待ち時間は5分）");
  console.log(`- 取得したリフレッシュトークンを .env.local の ${ENV_KEY} に保存します（画面には表示しません）`);
  console.log(`- 現在の ${ENV_KEY}: ${alreadySet ? "設定済み" : "未設定"}`);
  if (alreadySet && !overwrite) {
    console.log("  設定済みのため、このままでは保存しません。置き換える場合は --overwrite を付けてください。");
  }
  if (!confirmed) {
    console.log("\nまだ実行していません。実行する場合は --confirm を付けてください。");
    return 0;
  }
  if (alreadySet && !overwrite) return 1;

  const state = randomBytes(24).toString("base64url");
  const callback = await startCallbackServer(state);
  const timer = setTimeout(() => {
    console.error("5分以内に認可されなかったため終了します。");
    callback.close();
    process.exit(1);
  }, TIMEOUT_MS);

  try {
    const client = new OAuth2Client({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, redirectUri: callback.redirectUri });
    const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
    if (!codeChallenge) throw new Error("PKCE の値を作れませんでした");
    const authUrl = client.generateAuthUrl({
      access_type: "offline",
      prompt: "consent",
      scope: [SCOPE],
      state,
      code_challenge: codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256,
    });

    console.log("\n次の URL をブラウザで開き、受信用の Google アカウントで認可してください。");
    console.log("（URL にはクライアント ID が含まれますが、シークレットやトークンは含まれません）\n");
    console.log(authUrl);

    const answer = await callback.result;
    if ("error" in answer) {
      console.error(`\n認可されませんでした（${answer.error}）。`);
      return 1;
    }

    console.log("[進捗] 認可コードを受け取りました。トークンを取得しています");
    const { tokens } = await client.getToken({ code: answer.code, codeVerifier, redirect_uri: callback.redirectUri });
    const granted = (tokens.scope ?? "").split(" ").filter(Boolean);
    if (!granted.includes(SCOPE)) {
      console.error("\ngmail.readonly が許可されていないため、保存しませんでした。同意画面でチェックを入れて、やり直してください。");
      return 1;
    }
    if (granted.some((s) => s.endsWith("/gmail.metadata"))) {
      console.error("\ngmail.metadata も許可されているため、保存しませんでした（本文を取得できなくなるため）。同意画面のスコープから外してください。");
      return 1;
    }
    if (!tokens.refresh_token) {
      console.error("\nリフレッシュトークンが返されませんでした。Google アカウントの「サードパーティ製のアプリとサービス」でこのアプリのアクセスを削除してから、やり直してください。");
      return 1;
    }

    console.log("[進捗] トークンを取得しました。.env.local に保存しています");
    const how = await saveRefreshToken(tokens.refresh_token, overwrite);
    console.log(`\n成功: リフレッシュトークンを .env.local の ${ENV_KEY} に${how}（値は表示しません）。`);
    console.log(`許可されたスコープ: ${granted.join(" ")}`);
    return 0;
  } finally {
    clearTimeout(timer);
    callback.close();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    // Google のエラー本文にはトークンが含まれないが、念のためエラー名と短い説明だけを出す
    const message = error instanceof Error ? error.message.slice(0, 200) : "unknown";
    console.error("スクリプトが失敗しました:", error instanceof Error ? error.name : "unknown", message);
    process.exitCode = 1;
  },
);
