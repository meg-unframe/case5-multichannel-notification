/**
 * 通知の確認用スクリプト: 検証用問い合わせ T16（クレーム）を使い、
 * 責任者の LINE と Slack のクレーム用チャンネルへ、テスト通知を1通ずつ送る。
 *
 * 使い方:
 *   npm run notify:test                       # 送信内容の確認だけ（送らない）
 *   npm run notify:test -- --confirm          # 実際に送る（LINE の無料枠を1通使う）
 *   npm run notify:test -- --confirm --review # 警告用チャンネルへの「要確認」も送る
 *
 * - Claude API とデータベースは使わない（分類結果は固定値、送信記録は残さない）
 * - 必要な環境変数: SLACK_BOT_TOKEN・SLACK_CHANNEL_*・LINE_CHANNEL_ACCESS_TOKEN・LINE_MANAGER_USER_ID（.env.local）
 * - トークンや送信先の ID は表示しない
 */
import { randomUUID } from "node:crypto";
import { EnvError, lineNotifyEnvSchema, parseEnvWith, slackEnvSchema } from "../src/lib/env.js";
import { buildLineEmergencyText, buildSlackInquiryMessage, buildSlackReviewMessage } from "../src/lib/notify/format.js";
import { createLinePushClient } from "../src/lib/notify/line.js";
import { createSlackClient } from "../src/lib/notify/slack.js";
import type { NotifyClassification, NotifyInquiry, SendResult } from "../src/lib/notify/types.js";
import { loadFixtureInquiries } from "../tests/fixtures/inquiries.js";

function describe(result: SendResult): string {
  return result.ok ? "成功" : `失敗（${result.error}${result.retryable ? "・再試行で成功する可能性あり" : ""}）`;
}

async function main(): Promise<number> {
  const confirmed = process.argv.includes("--confirm");
  const withReview = process.argv.includes("--review");

  let slackEnv;
  let lineEnv;
  try {
    slackEnv = parseEnvWith(slackEnvSchema, process.env);
    lineEnv = parseEnvWith(lineNotifyEnvSchema, process.env);
  } catch (error) {
    if (error instanceof EnvError) {
      console.error(`${error.message}\n.env.local に案件5専用の値を設定してください。`);
      return 2;
    }
    throw error;
  }

  const fixture = loadFixtureInquiries().find((item) => item.id === "T16");
  if (!fixture) throw new Error("検証用問い合わせ T16 が見つかりません");

  const inquiry: NotifyInquiry = {
    id: randomUUID(),
    source: fixture.source,
    subject: fixture.subject,
    body: `【テスト送信】${fixture.body}`,
    sender: fixture.sender,
    receivedAt: new Date(),
  };
  const classification: NotifyClassification = {
    category: "complaint",
    confidence: withReview ? 0.55 : 0.95,
    reason: "テスト送信（分類結果は固定値）",
    needsReview: withReview,
  };

  console.log("送信内容:");
  console.log(`- LINE（責任者）: クレームの緊急通知（${buildLineEmergencyText(inquiry).length}文字）`);
  console.log(`- Slack（クレーム用チャンネル）: ${buildSlackInquiryMessage(inquiry, classification).text}`);
  if (withReview) console.log(`- Slack（警告用チャンネル）: ${buildSlackReviewMessage(inquiry, classification).text}`);

  if (!confirmed) {
    console.log("\nまだ送っていません。LINE の無料枠（月200通）を1通使います。");
    console.log("送る場合: npm run notify:test -- --confirm");
    return 0;
  }

  const line = createLinePushClient({ channelAccessToken: lineEnv.LINE_CHANNEL_ACCESS_TOKEN });
  const slack = createSlackClient({ token: slackEnv.SLACK_BOT_TOKEN });

  const lineResult = await line.pushText({ to: lineEnv.LINE_MANAGER_USER_ID, text: buildLineEmergencyText(inquiry), retryKey: inquiry.id });
  console.log(`\nLINE（責任者）: ${describe(lineResult)}`);
  const slackResult = await slack.postMessage(slackEnv.SLACK_CHANNEL_COMPLAINT, buildSlackInquiryMessage(inquiry, classification));
  console.log(`Slack（クレーム用チャンネル）: ${describe(slackResult)}`);
  let reviewOk = true;
  if (withReview) {
    const reviewResult = await slack.postMessage(slackEnv.SLACK_CHANNEL_ALERT, buildSlackReviewMessage(inquiry, classification));
    console.log(`Slack（警告用チャンネル）: ${describe(reviewResult)}`);
    reviewOk = reviewResult.ok;
  }

  return lineResult.ok && slackResult.ok && reviewOk ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error("確認用スクリプトが想定外のエラーで終了しました:", error instanceof Error ? error.name : "unknown");
    process.exitCode = 1;
  },
);
