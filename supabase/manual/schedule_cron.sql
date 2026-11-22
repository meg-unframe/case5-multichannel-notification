-- 案件5 マルチチャネル通知: Cron ジョブの登録（本番の Supabase で手動実行する）
--
-- このファイルはマイグレーションではない。ローカルでは実行しない。
-- 実行場所: 案件5専用 Supabase プロジェクトの SQL Editor
--
-- 事前準備（値はこのファイルにもチャットにも書かない）
--   1. Vercel に CRON_TICK_SECRET を設定し、デプロイ済みであること
--   2. SQL Editor で Vault に次の2つを登録する（<...> は実際の値に置き換えて、その場で実行する）
--        select vault.create_secret('<https://Vercelのドメイン/api/cron/tick>', 'case5_tick_url');
--        select vault.create_secret('<CRON_TICK_SECRET と同じ値>', 'case5_tick_secret');
--      ※ 公式ドキュメントの注意: リクエストの送信待ちの間、秘密トークンは net.http_request_queue に入り、
--        データベースにログインできるロールから読める。tick を起動する以外の権限を持たない専用の値にする。
--   3. 登録の確認（値は表示しない）
--        select name from vault.decrypted_secrets where name like 'case5_tick_%';
--
-- pg_cron の時刻は UTC。同じ名前で再実行すると、既存のジョブが置き換わる。

-- 毎分: 未処理・失敗分の再処理とクレームの見張り（Vercel の /api/cron/tick を呼ぶ）
select cron.schedule(
  'case5-tick',
  '* * * * *',
  $$select public.invoke_tick()$$
);

-- 毎日 03:17 UTC（日本時間 12:17）: Cron と pg_net の古い記録を削除する
-- 毎分の実行で月に約4.3万行たまるため
select cron.schedule(
  'case5-cleanup',
  '17 3 * * *',
  $$
    delete from cron.job_run_details where end_time < now() - interval '3 days';
    delete from net._http_response where created < now() - interval '1 day';
  $$
);

-- 登録の確認
select jobid, jobname, schedule, active from cron.job where jobname like 'case5-%' order by jobname;

-- 止めるとき
--   select cron.unschedule('case5-tick');
--   select cron.unschedule('case5-cleanup');
