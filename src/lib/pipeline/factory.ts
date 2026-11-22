import { classifyInquiry } from "../classify/classify.js";
import { createAnthropicClient, createClassifierTransport } from "../classify/client.js";
import { createServerSupabase, type DbClient } from "../db/supabase.js";
import type { ProcessingEnv } from "../env.js";
import type { Logger } from "../log.js";
import { sendAlert } from "../notify/alert.js";
import { dispatchNotifications } from "../notify/dispatch.js";
import { createLinePushClient } from "../notify/line.js";
import { createSlackClient } from "../notify/slack.js";
import { createSupabaseNotificationStore } from "../notify/store.js";
import { createSupabaseQueueStore } from "../queue/worker-store.js";
import type { WorkerDeps } from "./worker.js";

/** 環境変数から、キューの処理（分類・通知・警告）に必要な部品を組み立てる */
export function createWorkerDeps(env: ProcessingEnv, logger: Logger, db: DbClient = createServerSupabase(env)): WorkerDeps {
  const queue = createSupabaseQueueStore(db);
  const store = createSupabaseNotificationStore(db);
  const slack = createSlackClient({ token: env.SLACK_BOT_TOKEN });
  const line = createLinePushClient({ channelAccessToken: env.LINE_CHANNEL_ACCESS_TOKEN });
  const transport = createClassifierTransport(createAnthropicClient(env));

  return {
    queue,
    logger,
    classify: (input) => classifyInquiry(input, { transport, model: env.CLAUDE_MODEL }),
    notify: (inquiry, classification) =>
      dispatchNotifications(inquiry, classification, {
        store,
        slack,
        line,
        slackChannels: {
          rental: env.SLACK_CHANNEL_RENTAL,
          sale: env.SLACK_CHANNEL_SALE,
          viewing: env.SLACK_CHANNEL_VIEWING,
          complaint: env.SLACK_CHANNEL_COMPLAINT,
        },
        slackAlertChannel: env.SLACK_CHANNEL_ALERT,
        lineManagerUserId: env.LINE_MANAGER_USER_ID,
        logger,
      }),
    alert: (inquiry, details) => sendAlert(inquiry, details, { store, slack, alertChannel: env.SLACK_CHANNEL_ALERT, logger }),
  };
}
