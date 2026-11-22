import type { EnvName } from "../env.js";

/** 問い合わせの分類（データベースの inquiries.category と同じ値） */
export const CATEGORIES = ["rental", "sale", "viewing", "complaint"] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Readonly<Record<Category, string>> = {
  rental: "賃貸",
  sale: "売買",
  viewing: "内見",
  complaint: "クレーム",
};

/** 分類ごとの通知先 Slack チャンネル（環境変数名） */
export const CATEGORY_SLACK_CHANNEL_ENV: Readonly<Record<Category, EnvName>> = {
  rental: "SLACK_CHANNEL_RENTAL",
  sale: "SLACK_CHANNEL_SALE",
  viewing: "SLACK_CHANNEL_VIEWING",
  complaint: "SLACK_CHANNEL_COMPLAINT",
};

/** この値未満の確信度は「要確認」として警告チャンネルにも流す */
export const REVIEW_CONFIDENCE_THRESHOLD = 0.6;

export function isCategory(value: unknown): value is Category {
  return typeof value === "string" && (CATEGORIES as readonly string[]).includes(value);
}
