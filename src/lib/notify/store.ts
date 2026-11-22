import { dbErrorCode, type DbClient } from "../db/supabase.js";
import type { NotificationChannel } from "./types.js";

/** 通知の送信記録（データベースの begin_notification / finish_notification） */
export type NotificationStore = {
  /** 送信してよければ true。送信済みなら false */
  begin(inquiryId: string, channel: NotificationChannel): Promise<boolean>;
  finish(
    inquiryId: string,
    channel: NotificationChannel,
    outcome: { readonly ok: true; readonly externalRef: string | null } | { readonly ok: false; readonly error: string },
  ): Promise<void>;
};

export class NotificationStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotificationStoreError";
  }
}

export function createSupabaseNotificationStore(db: Pick<DbClient, "rpc">): NotificationStore {
  return {
    async begin(inquiryId, channel) {
      const { data, error } = await db.rpc("begin_notification", { p_inquiry_id: inquiryId, p_channel: channel });
      if (error) throw new NotificationStoreError(`begin_notification に失敗しました（code: ${dbErrorCode(error)}）`);
      return data === true;
    },

    async finish(inquiryId, channel, outcome) {
      const args = outcome.ok
        ? { p_inquiry_id: inquiryId, p_channel: channel, p_ok: true, ...(outcome.externalRef ? { p_external_ref: outcome.externalRef } : {}) }
        : { p_inquiry_id: inquiryId, p_channel: channel, p_ok: false, p_error: outcome.error };
      const { error } = await db.rpc("finish_notification", args);
      if (error) throw new NotificationStoreError(`finish_notification に失敗しました（code: ${dbErrorCode(error)}）`);
    },
  };
}
