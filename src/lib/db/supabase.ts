import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { SupabaseEnv } from "../env.js";
import type { Database } from "./database.types.js";

/** サーバー側だけで使う Supabase クライアント（Secret key = service_role の権限） */
export type DbClient = SupabaseClient<Database>;

export function createServerSupabase(env: SupabaseEnv): DbClient {
  return createClient<Database>(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** Supabase のエラーから記録してよい情報（コードだけ）を取り出す */
export function dbErrorCode(error: { code?: string | undefined } | null | undefined): string {
  return error?.code ?? "unknown";
}
