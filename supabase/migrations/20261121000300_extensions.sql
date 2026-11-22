-- 案件5 マルチチャネル通知: pg_cron / pg_net と、毎分の tick を呼び出す関数
--
-- ここでは拡張機能の有効化と関数の定義だけを行う。
-- 毎分のジョブ登録は環境ごとに URL と秘密情報が違うため、
-- supabase/manual/schedule_cron.sql を本番で手動実行する。

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- ============================================================
-- Vercel の /api/cron/tick を呼び出す
-- ============================================================
-- URL と秘密トークンは Vault から読む（このファイルやジョブ定義には書かない）。
--   case5_tick_url    : 例 https://<Vercel のドメイン>/api/cron/tick
--   case5_tick_secret : Vercel の CRON_TICK_SECRET と同じ値（32文字以上）
-- どちらかが未登録なら何もしない（ローカルで不要な通信を起こさない）。
-- 戻り値: pg_net のリクエスト ID。未設定でスキップした場合は null
create or replace function public.invoke_tick()
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_url        text;
  v_secret     text;
  v_request_id bigint;
begin
  select ds.decrypted_secret into v_url
  from vault.decrypted_secrets ds
  where ds.name = 'case5_tick_url';

  select ds.decrypted_secret into v_secret
  from vault.decrypted_secrets ds
  where ds.name = 'case5_tick_secret';

  if v_url is null or v_secret is null then
    raise notice 'invoke_tick: Vault の case5_tick_url / case5_tick_secret が未設定のためスキップしました';
    return null;
  end if;

  -- Vercel 側はすぐに 202 を返し、処理は waitUntil で続ける。そのためタイムアウトは短くてよい
  select net.http_post(
    url                  := v_url,
    headers              := jsonb_build_object(
                              'Content-Type', 'application/json',
                              'Authorization', 'Bearer ' || v_secret
                            ),
    body                 := jsonb_build_object('source', 'pg_cron'),
    timeout_milliseconds := 5000
  ) into v_request_id;

  return v_request_id;
end;
$$;

-- pg_cron のジョブ（所有者 postgres）からだけ呼ぶ。API 経由では呼ばせない
revoke execute on function public.invoke_tick() from public, anon, authenticated, service_role;
