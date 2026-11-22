import { CATEGORY_LABELS } from "../classify/categories.js";
import type { NotifyClassification, NotifyInquiry } from "./types.js";

/**
 * 通知文の作成。
 *
 * - お客様が書いた文字列（件名・本文・送信者）は Slack の制御文字（& < >）を文字参照に置き換える。
 *   本文に <!channel> や <@U...> と書かれていても、全員宛ての通知やメンションにならない
 * - Slack: 件名・本文の先頭300文字・送信者を載せる
 * - LINE（責任者の個人端末に届く）: 分類・受信時刻・本文の先頭100文字だけ。送信者は載せない
 */

export const SLACK_BODY_EXCERPT_CHARS = 300;
export const LINE_BODY_EXCERPT_CHARS = 100;
/** Slack の上限: ヘッダー150文字、セクション3000文字 */
const SLACK_HEADER_MAX = 150;
const SLACK_SECTION_MAX = 3000;
/** LINE のテキストメッセージの上限（UTF-16 の単位で数える） */
export const LINE_TEXT_MAX_UTF16 = 5000;

export type SlackMessage = {
  /** 通知のプレビューなどに使われる代わりのテキスト */
  readonly text: string;
  readonly blocks: readonly Record<string, unknown>[];
};

export function escapeSlack(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** 文字数（サロゲートペアを1文字と数える）で抜粋する。切った場合は「…」を付ける */
export function excerpt(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+\n/g, "\n").trim();
  const chars = [...normalized];
  return chars.length <= maxChars ? normalized : `${chars.slice(0, maxChars).join("")}…`;
}

const JST = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function formatJst(date: Date): string {
  return `${JST.format(date)}（日本時間）`;
}

function sourceLabel(source: NotifyInquiry["source"]): string {
  return source === "gmail" ? "メール" : "LINE";
}

function limitChars(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

function mrkdwnSection(text: string): Record<string, unknown> {
  return { type: "section", text: { type: "mrkdwn", text: limitChars(text, SLACK_SECTION_MAX) } };
}

function inquiryBlocks(inquiry: NotifyInquiry, classification: NotifyClassification): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [
    {
      type: "section",
      fields: [
        { type: "mrkdwn", text: `*分類*\n${CATEGORY_LABELS[classification.category]}` },
        { type: "mrkdwn", text: `*受付経路*\n${sourceLabel(inquiry.source)}` },
        { type: "mrkdwn", text: `*受信時刻*\n${formatJst(inquiry.receivedAt)}` },
        { type: "mrkdwn", text: `*確信度*\n${classification.confidence.toFixed(2)}` },
      ],
    },
  ];
  if (inquiry.subject) {
    blocks.push(mrkdwnSection(`*件名*\n${escapeSlack(excerpt(inquiry.subject, 200))}`));
  }
  blocks.push(mrkdwnSection(`*本文（先頭${SLACK_BODY_EXCERPT_CHARS}文字）*\n${escapeSlack(excerpt(inquiry.body, SLACK_BODY_EXCERPT_CHARS))}`));
  blocks.push({
    type: "context",
    elements: [
      { type: "mrkdwn", text: `分類の理由: ${escapeSlack(excerpt(classification.reason, 300))}` },
      { type: "mrkdwn", text: `送信者: ${inquiry.sender ? escapeSlack(excerpt(inquiry.sender, 200)) : "不明"}` },
      { type: "mrkdwn", text: `問い合わせID: ${inquiry.id}` },
    ],
  });
  return blocks;
}

/** 分類に対応するチャンネルへの通常の通知 */
export function buildSlackInquiryMessage(inquiry: NotifyInquiry, classification: NotifyClassification): SlackMessage {
  const label = CATEGORY_LABELS[classification.category];
  const title = classification.category === "complaint" ? `【クレーム】新しい問い合わせ（${sourceLabel(inquiry.source)}）` : `【${label}】新しい問い合わせ（${sourceLabel(inquiry.source)}）`;
  return {
    text: `${title} ${formatJst(inquiry.receivedAt)}`,
    blocks: [{ type: "header", text: { type: "plain_text", text: limitChars(title, SLACK_HEADER_MAX), emoji: true } }, ...inquiryBlocks(inquiry, classification)],
  };
}

/** 確信度が低い問い合わせの「要確認」通知（警告用チャンネル） */
export function buildSlackReviewMessage(inquiry: NotifyInquiry, classification: NotifyClassification): SlackMessage {
  const title = `【要確認】分類の確信度が低い問い合わせ（${CATEGORY_LABELS[classification.category]}・${classification.confidence.toFixed(2)}）`;
  return {
    text: `${title} ${formatJst(inquiry.receivedAt)}`,
    blocks: [
      { type: "header", text: { type: "plain_text", text: limitChars(title, SLACK_HEADER_MAX), emoji: true } },
      mrkdwnSection("自動分類の確信度が低いため、担当者が内容を確認し、必要なら正しいチャンネルへ共有してください。"),
      ...inquiryBlocks(inquiry, classification),
    ],
  };
}

/** 警告の種類 */
export type AlertKind = "overdue" | "dead" | "unclassifiable";

export type AlertDetails = {
  readonly kind: AlertKind;
  readonly category: NotifyClassification["category"] | null;
  readonly attempts: number;
  /** 記録用のエラーコード（本文や秘密情報は含まない） */
  readonly lastError: string | null;
  readonly now: Date;
};

const ALERT_TITLES: Readonly<Record<AlertKind, string>> = {
  overdue: "【警告】受信から3分を過ぎても通知できていない問い合わせ",
  dead: "【警告】通知をあきらめた問い合わせ（再試行の上限）",
  unclassifiable: "【警告】自動で分類できなかった問い合わせ",
};

const ALERT_GUIDANCE: Readonly<Record<AlertKind, string>> = {
  overdue: "自動の再試行を続けています。クレームの可能性があるため、担当者が内容を確認してください。",
  dead: "自動の再試行を終了しました。担当者が内容を確認し、必要な対応と連絡をしてください。",
  unclassifiable: "AI による分類ができませんでした（再試行しても結果が変わらない失敗）。担当者が内容を確認して振り分けてください。",
};

/** 警告用チャンネルへの警告（未通知・通知をあきらめた・分類できなかった） */
export function buildSlackAlertMessage(inquiry: NotifyInquiry, details: AlertDetails): SlackMessage {
  const minutes = Math.max(0, Math.floor((details.now.getTime() - inquiry.receivedAt.getTime()) / 60_000));
  const categoryText = details.category ? CATEGORY_LABELS[details.category] : "未分類（クレームの可能性あり）";
  const title = ALERT_TITLES[details.kind];
  return {
    text: `${title}（${categoryText}・受信から${minutes}分）`,
    blocks: [
      { type: "header", text: { type: "plain_text", text: limitChars(title, SLACK_HEADER_MAX), emoji: true } },
      mrkdwnSection(ALERT_GUIDANCE[details.kind]),
      {
        type: "section",
        fields: [
          { type: "mrkdwn", text: `*分類*\n${categoryText}` },
          { type: "mrkdwn", text: `*受付経路*\n${sourceLabel(inquiry.source)}` },
          { type: "mrkdwn", text: `*受信時刻*\n${formatJst(inquiry.receivedAt)}（${minutes}分前）` },
          { type: "mrkdwn", text: `*試行回数*\n${details.attempts}回` },
        ],
      },
      ...(inquiry.subject ? [mrkdwnSection(`*件名*\n${escapeSlack(excerpt(inquiry.subject, 200))}`)] : []),
      mrkdwnSection(`*本文（先頭${SLACK_BODY_EXCERPT_CHARS}文字）*\n${escapeSlack(excerpt(inquiry.body, SLACK_BODY_EXCERPT_CHARS))}`),
      {
        type: "context",
        elements: [
          { type: "mrkdwn", text: `最後のエラー: ${details.lastError ? escapeSlack(excerpt(details.lastError, 200)) : "なし"}` },
          { type: "mrkdwn", text: `送信者: ${inquiry.sender ? escapeSlack(excerpt(inquiry.sender, 200)) : "不明"}` },
          { type: "mrkdwn", text: `問い合わせID: ${inquiry.id}` },
        ],
      },
    ],
  };
}

function utf16Truncate(text: string, maxUnits: number): string {
  if (text.length <= maxUnits) return text;
  let result = "";
  for (const char of text) {
    if (result.length + char.length > maxUnits - 1) break;
    result += char;
  }
  return `${result}…`;
}

/**
 * 責任者への LINE 緊急通知（クレーム）。
 * 再送防止キー（X-Line-Retry-Key）で同じ内容を送り直すため、
 * 再分類で変わりうる確信度・理由は入れず、問い合わせの内容だけで作る
 */
export function buildLineEmergencyText(inquiry: NotifyInquiry): string {
  const text = [
    "【緊急】クレームの問い合わせが届きました",
    `受信: ${formatJst(inquiry.receivedAt)}`,
    `経路: ${sourceLabel(inquiry.source)}`,
    `内容: ${excerpt(inquiry.body, LINE_BODY_EXCERPT_CHARS)}`,
    "",
    "詳細は Slack のクレーム用チャンネルで確認してください。",
  ].join("\n");
  return utf16Truncate(text, LINE_TEXT_MAX_UTF16);
}
