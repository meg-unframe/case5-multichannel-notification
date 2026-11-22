import { dbErrorCode, type DbClient } from "../db/supabase.js";

/** Gmail の取り込み位置（historyId）の読み書き */
export type GmailStateStore = {
  getLastHistoryId(emailAddress: string): Promise<string | null>;
  /** 取り込み位置を進める（後戻りはしない）。更新後の値を返す */
  advance(emailAddress: string, historyId: string): Promise<string>;
};

/** watch の登録と、取り込み対象のアカウントの一覧（tick・daily で使う） */
export type GmailWatchStore = {
  listEmailAddresses(): Promise<string[]>;
  /** watch の有効期限を記録する。取り込み位置が未記録なら historyId を基準として記録する（後戻りはしない） */
  recordWatch(emailAddress: string, historyId: string, expiration: Date): Promise<void>;
};

export class GmailStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GmailStateError";
  }
}

function toSafeNumber(historyId: string): number {
  const value = Number(historyId);
  if (!/^\d+$/.test(historyId) || !Number.isSafeInteger(value)) {
    throw new GmailStateError("historyId が扱える範囲の整数ではありません");
  }
  return value;
}

export function createSupabaseGmailState(db: Pick<DbClient, "from" | "rpc">): GmailStateStore & GmailWatchStore {
  return {
    async listEmailAddresses() {
      const { data, error } = await db.from("gmail_sync_state").select("email_address").order("email_address");
      if (error) throw new GmailStateError(`アカウントの一覧を読めませんでした（code: ${dbErrorCode(error)}）`);
      return (data ?? []).map((row) => row.email_address);
    },

    async recordWatch(emailAddress, historyId, expiration) {
      const { error } = await db.rpc("record_gmail_watch", {
        p_email: emailAddress.toLowerCase(),
        p_history_id: toSafeNumber(historyId),
        p_expiration: expiration.toISOString(),
      });
      if (error) throw new GmailStateError(`watch の記録に失敗しました（code: ${dbErrorCode(error)}）`);
    },

    async getLastHistoryId(emailAddress) {
      const { data, error } = await db
        .from("gmail_sync_state")
        .select("last_history_id")
        .eq("email_address", emailAddress.toLowerCase())
        .maybeSingle();
      if (error) throw new GmailStateError(`取り込み位置を読めませんでした（code: ${dbErrorCode(error)}）`);
      const value = data?.last_history_id;
      return value === null || value === undefined ? null : String(value);
    },

    async advance(emailAddress, historyId) {
      const { data, error } = await db.rpc("advance_gmail_history", {
        p_email: emailAddress.toLowerCase(),
        p_history_id: toSafeNumber(historyId),
      });
      if (error) throw new GmailStateError(`取り込み位置を更新できませんでした（code: ${dbErrorCode(error)}）`);
      return String(data);
    },
  };
}
