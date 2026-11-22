import { errorName, type Logger } from "../log.js";
import { buildSlackAlertMessage, type AlertDetails } from "./format.js";
import type { SlackClient } from "./slack.js";
import type { NotificationStore } from "./store.js";
import type { NotifyInquiry } from "./types.js";

/**
 * 警告用チャンネルへの警告（slack_alert）を送る。
 * 1件の問い合わせにつき1回だけ（notifications の (inquiry_id, 'slack_alert') で二重送信を防ぐ）。
 * 先に「3分を過ぎても未通知」を送った問い合わせが後で dead になっても、警告は重ねて送らない。
 */

export type AlertDeps = {
  readonly store: NotificationStore;
  readonly slack: SlackClient;
  readonly alertChannel: string;
  readonly logger: Logger;
};

export type AlertOutcome = "sent" | "already_sent" | "failed";

export async function sendAlert(inquiry: NotifyInquiry, details: AlertDetails, deps: AlertDeps): Promise<AlertOutcome> {
  if (!(await deps.store.begin(inquiry.id, "slack_alert"))) {
    return "already_sent";
  }
  const result = await deps.slack.postMessage(deps.alertChannel, buildSlackAlertMessage(inquiry, details));
  if (result.ok) {
    try {
      await deps.store.finish(inquiry.id, "slack_alert", { ok: true, externalRef: result.externalRef });
    } catch (error) {
      deps.logger("error", "notification_finish_failed", { inquiryId: inquiry.id, channel: "slack_alert", error: errorName(error) });
    }
    deps.logger("info", "alert_sent", { inquiryId: inquiry.id, kind: details.kind });
    return "sent";
  }
  await deps.store.finish(inquiry.id, "slack_alert", { ok: false, error: result.error });
  deps.logger("error", "alert_send_failed", { inquiryId: inquiry.id, kind: details.kind, error: result.error });
  return "failed";
}
