/**
 * Gmail の watch を登録・更新する（初回の登録用。以降は daily の Cron が毎日更新する）。
 *
 * 使い方:
 *   npm run gmail:watch                # 実行内容の確認だけ（Google・Supabase には接続しない）
 *   npm run gmail:watch -- --confirm   # watch を登録し、取り込みの基準位置と有効期限を Supabase に記録する
 *
 * 必要な環境変数（.env.local）: SUPABASE_URL・SUPABASE_SECRET_KEY・GMAIL_PUBSUB_TOPIC・GOOGLE_CLIENT_ID・GOOGLE_CLIENT_SECRET・GOOGLE_REFRESH_TOKEN
 * 前提: Pub/Sub のトピックが作成済みで、gmail-api-push@system.gserviceaccount.com に発行の権限があること。
 * 秘密情報とメールアドレスは表示しない。
 */
import { createServerSupabase } from "../src/lib/db/supabase.js";
import { dailyEnvSchema, EnvError, parseEnvWith } from "../src/lib/env.js";
import { createGmailApi, createOAuthAccessTokenProvider } from "../src/lib/gmail/api.js";
import { createSupabaseGmailState } from "../src/lib/gmail/state.js";
import { describeSyncError } from "../src/lib/gmail/sync.js";
import { renewGmailWatch } from "../src/lib/gmail/watch.js";
import { silentLogger } from "../src/lib/log.js";

async function main(): Promise<number> {
  const confirmed = process.argv.includes("--confirm");
  let env;
  try {
    // CRON_SECRET は不要なため、ダミー値で検査を通す（daily の変数のうち Gmail と Supabase の値だけを使う）
    env = parseEnvWith(dailyEnvSchema, { ...process.env, CRON_SECRET: "x".repeat(32) });
  } catch (error) {
    if (error instanceof EnvError) {
      console.error(`${error.message}\n.env.local に案件5専用の値を設定してください。`);
      return 2;
    }
    throw error;
  }

  console.log("実行内容: Gmail の受信トレイ（INBOX）の変更を、設定済みの Pub/Sub トピックへ通知するよう登録します。");
  if (!confirmed) {
    console.log("まだ実行していません。実行する場合: npm run gmail:watch -- --confirm");
    return 0;
  }

  try {
    const result = await renewGmailWatch(
      {
        api: createGmailApi({ getAccessToken: createOAuthAccessTokenProvider(env) }),
        store: createSupabaseGmailState(createServerSupabase(env)),
        logger: silentLogger,
      },
      env.GMAIL_PUBSUB_TOPIC,
    );
    console.log(`登録しました。有効期限: ${result.expiration.toISOString()}（daily の Cron が毎日更新します）`);
    return 0;
  } catch (error) {
    const info = describeSyncError(error);
    console.error(`登録に失敗しました（${info.error}${info.status ? `・HTTP ${info.status}` : ""}）`);
    return 1;
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error("スクリプトが想定外のエラーで終了しました:", error instanceof Error ? error.name : "unknown");
    process.exitCode = 1;
  },
);
