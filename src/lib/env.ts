import { z } from "zod";

/**
 * 環境変数の読み込みと検査。
 *
 * - 空文字（.env で `KEY=` のまま）は未設定として扱う
 * - エラーメッセージには変数名と問題の種類だけを含め、値は決して含めない
 */

const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";

const required = z.string().min(1);
const httpsUrl = z.url().refine((value) => value.startsWith("https://"));
/** Supabase の URL: https のみ。ただしローカル開発（localhost / 127.0.0.1）は http も認める */
const supabaseUrl = z.url().refine((value) => {
  if (value.startsWith("https://")) return true;
  const { protocol, hostname } = new URL(value);
  return protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1");
});
const cronSecret = z.string().min(32);
const slackChannelId = z.string().regex(/^[CG][A-Z0-9]{8,}$/);

export const envSchema = z.object({
  // Claude
  ANTHROPIC_API_KEY: required,
  CLAUDE_MODEL: required.default(DEFAULT_CLAUDE_MODEL),

  // Supabase（サーバー側のみ）
  SUPABASE_URL: supabaseUrl,
  SUPABASE_SECRET_KEY: required,

  // Cron の認証
  CRON_TICK_SECRET: cronSecret,
  CRON_SECRET: cronSecret,

  // LINE Messaging API
  LINE_CHANNEL_SECRET: required,
  LINE_CHANNEL_ACCESS_TOKEN: required,
  LINE_MANAGER_USER_ID: z.string().regex(/^U[0-9a-f]{32}$/),

  // Slack
  SLACK_BOT_TOKEN: z.string().startsWith("xoxb-"),
  SLACK_CHANNEL_RENTAL: slackChannelId,
  SLACK_CHANNEL_SALE: slackChannelId,
  SLACK_CHANNEL_VIEWING: slackChannelId,
  SLACK_CHANNEL_COMPLAINT: slackChannelId,
  SLACK_CHANNEL_ALERT: slackChannelId,

  // Gmail / Cloud Pub/Sub
  GMAIL_PUBSUB_TOPIC: z.string().regex(/^projects\/[^/]+\/topics\/[^/]+$/),
  GMAIL_PUBSUB_AUDIENCE: httpsUrl,
  GMAIL_PUBSUB_SERVICE_ACCOUNT: z.email(),
  GOOGLE_CLIENT_ID: required,
  GOOGLE_CLIENT_SECRET: required,
  GOOGLE_REFRESH_TOKEN: required,
});

export type Env = z.infer<typeof envSchema>;
export type EnvName = keyof typeof envSchema.shape;

/** Claude による分類だけに必要な変数（評価スクリプトなどで使う） */
export const claudeEnvSchema = envSchema.pick({ ANTHROPIC_API_KEY: true, CLAUDE_MODEL: true });
export type ClaudeEnv = z.infer<typeof claudeEnvSchema>;

/** Supabase（サーバー側）に必要な変数 */
export const supabaseEnvSchema = envSchema.pick({ SUPABASE_URL: true, SUPABASE_SECRET_KEY: true });
export type SupabaseEnv = z.infer<typeof supabaseEnvSchema>;

/** LINE の Webhook に必要な変数 */
export const lineWebhookEnvSchema = envSchema.pick({
  SUPABASE_URL: true,
  SUPABASE_SECRET_KEY: true,
  LINE_CHANNEL_SECRET: true,
});
export type LineWebhookEnv = z.infer<typeof lineWebhookEnvSchema>;

/** Gmail（Pub/Sub）の Webhook に必要な変数 */
export const gmailWebhookEnvSchema = envSchema.pick({
  SUPABASE_URL: true,
  SUPABASE_SECRET_KEY: true,
  GMAIL_PUBSUB_AUDIENCE: true,
  GMAIL_PUBSUB_SERVICE_ACCOUNT: true,
  GOOGLE_CLIENT_ID: true,
  GOOGLE_CLIENT_SECRET: true,
  GOOGLE_REFRESH_TOKEN: true,
});
export type GmailWebhookEnv = z.infer<typeof gmailWebhookEnvSchema>;

/** Slack 通知に必要な変数 */
export const slackEnvSchema = envSchema.pick({
  SLACK_BOT_TOKEN: true,
  SLACK_CHANNEL_RENTAL: true,
  SLACK_CHANNEL_SALE: true,
  SLACK_CHANNEL_VIEWING: true,
  SLACK_CHANNEL_COMPLAINT: true,
  SLACK_CHANNEL_ALERT: true,
});
export type SlackEnv = z.infer<typeof slackEnvSchema>;

/** 責任者への LINE 緊急通知に必要な変数 */
export const lineNotifyEnvSchema = envSchema.pick({
  LINE_CHANNEL_ACCESS_TOKEN: true,
  LINE_MANAGER_USER_ID: true,
});
export type LineNotifyEnv = z.infer<typeof lineNotifyEnvSchema>;

/** キューの処理（分類・通知）に必要な変数 */
export const processingEnvSchema = envSchema.pick({
  SUPABASE_URL: true,
  SUPABASE_SECRET_KEY: true,
  ANTHROPIC_API_KEY: true,
  CLAUDE_MODEL: true,
  SLACK_BOT_TOKEN: true,
  SLACK_CHANNEL_RENTAL: true,
  SLACK_CHANNEL_SALE: true,
  SLACK_CHANNEL_VIEWING: true,
  SLACK_CHANNEL_COMPLAINT: true,
  SLACK_CHANNEL_ALERT: true,
  LINE_CHANNEL_ACCESS_TOKEN: true,
  LINE_MANAGER_USER_ID: true,
});
export type ProcessingEnv = z.infer<typeof processingEnvSchema>;

/** 毎分の tick に必要な変数（Gmail の取りこぼし確認の変数は別に読み、なければその処理だけ飛ばす） */
export const tickEnvSchema = processingEnvSchema.extend({ CRON_TICK_SECRET: envSchema.shape.CRON_TICK_SECRET });
export type TickEnv = z.infer<typeof tickEnvSchema>;

/** Gmail API の呼び出しに必要な変数 */
export const gmailApiEnvSchema = envSchema.pick({
  GOOGLE_CLIENT_ID: true,
  GOOGLE_CLIENT_SECRET: true,
  GOOGLE_REFRESH_TOKEN: true,
});
export type GmailApiEnv = z.infer<typeof gmailApiEnvSchema>;

/** 1日1回の daily（Gmail の watch の更新）に必要な変数 */
export const dailyEnvSchema = envSchema.pick({
  CRON_SECRET: true,
  SUPABASE_URL: true,
  SUPABASE_SECRET_KEY: true,
  GMAIL_PUBSUB_TOPIC: true,
  GOOGLE_CLIENT_ID: true,
  GOOGLE_CLIENT_SECRET: true,
  GOOGLE_REFRESH_TOKEN: true,
});
export type DailyEnv = z.infer<typeof dailyEnvSchema>;

export type EnvProblem = {
  readonly name: string;
  readonly reason: "missing" | "invalid";
};

export class EnvError extends Error {
  readonly problems: readonly EnvProblem[];

  constructor(problems: readonly EnvProblem[]) {
    const summary = problems
      .map((p) => `${p.name}（${p.reason === "missing" ? "未設定" : "形式が不正"}）`)
      .join(", ");
    super(`環境変数の設定に問題があります: ${summary}`);
    this.name = "EnvError";
    this.problems = problems;
  }
}

type EnvSource = Readonly<Record<string, string | undefined>>;

/** 空白だけの値を未設定として扱うため、スキーマ対象のキーだけを取り出して正規化する */
function normalize(names: readonly string[], source: EnvSource): Record<string, string | undefined> {
  const normalized: Record<string, string | undefined> = {};
  for (const name of names) {
    const raw = source[name];
    const trimmed = raw?.trim();
    normalized[name] = trimmed === undefined || trimmed === "" ? undefined : trimmed;
  }
  return normalized;
}

/** 指定したスキーマ（envSchema の一部）で検査する */
export function parseEnvWith<S extends z.ZodObject>(schema: S, source: EnvSource): z.output<S> {
  const normalized = normalize(Object.keys(schema.shape), source);
  const result = schema.safeParse(normalized);
  if (result.success) {
    return result.data;
  }

  const names = new Set<string>();
  for (const issue of result.error.issues) {
    const head = issue.path[0];
    names.add(typeof head === "string" ? head : "(unknown)");
  }

  const problems: EnvProblem[] = [...names].sort().map((name) => ({
    name,
    reason: normalized[name] === undefined ? "missing" : "invalid",
  }));
  throw new EnvError(problems);
}

/** すべての変数を検査する */
export function parseEnv(source: EnvSource): Env {
  return parseEnvWith(envSchema, source);
}

/** 実行環境（process.env）から読み込む。呼び出しごとに検査する */
export function getEnv(): Env {
  return parseEnv(process.env);
}

/** 実行環境から Claude の変数だけを読み込む */
export function getClaudeEnv(): ClaudeEnv {
  return parseEnvWith(claudeEnvSchema, process.env);
}
