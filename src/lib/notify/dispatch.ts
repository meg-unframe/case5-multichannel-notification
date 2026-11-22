import type { Category } from "../classify/categories.js";
import { errorName, type Logger } from "../log.js";
import { buildLineEmergencyText, buildSlackInquiryMessage, buildSlackReviewMessage } from "./format.js";
import type { LinePushClient } from "./line.js";
import type { SlackClient } from "./slack.js";
import type { NotificationStore } from "./store.js";
import type { NotificationChannel, NotifyClassification, NotifyInquiry, SendResult } from "./types.js";

/**
 * 問い合わせ1件分の通知をまとめて行う。
 *
 * 送信ルール
 * - クレーム: 責任者の LINE へ先に送り、続いて Slack のクレーム用チャンネルへ
 * - それ以外: 分類に対応する Slack チャンネルへ
 * - 確信度が低い（needsReview）: 上記に加えて、警告用チャンネルへ「要確認」
 *
 * 二重送信の防止
 * - 通知先ごとに begin_notification で記録し、送信済みなら送らない
 * - LINE はさらに問い合わせ ID を再送防止キーにする（記録の更新に失敗して再実行しても二重に届かない）
 *
 * 1つの通知先が失敗しても、ほかの通知先には送る。すべて送れたかどうかを返し、
 * 呼び出し側（フェーズ6）が mark_notified / mark_failed を決める。
 */

export type DispatchDeps = {
  readonly store: NotificationStore;
  readonly slack: SlackClient;
  readonly line: LinePushClient;
  /** 分類ごとの Slack チャンネル ID */
  readonly slackChannels: Readonly<Record<Category, string>>;
  readonly slackAlertChannel: string;
  readonly lineManagerUserId: string;
  readonly logger: Logger;
};

export type ChannelOutcome =
  | { readonly channel: NotificationChannel; readonly status: "sent"; readonly externalRef: string | null }
  | { readonly channel: NotificationChannel; readonly status: "already_sent" }
  | { readonly channel: NotificationChannel; readonly status: "failed"; readonly retryable: boolean; readonly error: string };

export type DispatchResult = {
  /** すべての通知先に送れた（送信済みを含む） */
  readonly allSent: boolean;
  /** 失敗のうち、再試行で成功しうるものがある */
  readonly retryable: boolean;
  readonly outcomes: readonly ChannelOutcome[];
};

type Plan = { readonly channel: NotificationChannel; readonly send: () => Promise<SendResult> };

export function planNotifications(inquiry: NotifyInquiry, classification: NotifyClassification, deps: DispatchDeps): Plan[] {
  const plans: Plan[] = [];
  if (classification.category === "complaint") {
    plans.push({
      channel: "line_manager",
      send: () => deps.line.pushText({ to: deps.lineManagerUserId, text: buildLineEmergencyText(inquiry), retryKey: inquiry.id }),
    });
  }
  plans.push({
    channel: "slack",
    send: () => deps.slack.postMessage(deps.slackChannels[classification.category], buildSlackInquiryMessage(inquiry, classification)),
  });
  if (classification.needsReview) {
    plans.push({
      channel: "slack_review",
      send: () => deps.slack.postMessage(deps.slackAlertChannel, buildSlackReviewMessage(inquiry, classification)),
    });
  }
  return plans;
}

export async function dispatchNotifications(
  inquiry: NotifyInquiry,
  classification: NotifyClassification,
  deps: DispatchDeps,
): Promise<DispatchResult> {
  const outcomes: ChannelOutcome[] = [];

  for (const plan of planNotifications(inquiry, classification, deps)) {
    // 記録の読み書きに失敗した場合（データベースの障害）は例外のまま投げ、呼び出し側で再試行する
    if (!(await deps.store.begin(inquiry.id, plan.channel))) {
      outcomes.push({ channel: plan.channel, status: "already_sent" });
      continue;
    }

    const result = await plan.send();
    if (result.ok) {
      try {
        await deps.store.finish(inquiry.id, plan.channel, { ok: true, externalRef: result.externalRef });
      } catch (error) {
        // 送信はできている。記録だけ失敗した場合は、送信済みとして扱いログに残す
        deps.logger("error", "notification_finish_failed", { inquiryId: inquiry.id, channel: plan.channel, error: errorName(error) });
      }
      outcomes.push({ channel: plan.channel, status: "sent", externalRef: result.externalRef });
    } else {
      await deps.store.finish(inquiry.id, plan.channel, { ok: false, error: result.error });
      deps.logger("warn", "notification_send_failed", {
        inquiryId: inquiry.id,
        channel: plan.channel,
        error: result.error,
        retryable: result.retryable,
      });
      outcomes.push({ channel: plan.channel, status: "failed", retryable: result.retryable, error: result.error });
    }
  }

  const failures = outcomes.filter((o): o is Extract<ChannelOutcome, { status: "failed" }> => o.status === "failed");
  return {
    allSent: failures.length === 0,
    retryable: failures.some((f) => f.retryable),
    outcomes,
  };
}
