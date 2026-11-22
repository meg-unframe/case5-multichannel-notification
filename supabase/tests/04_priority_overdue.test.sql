-- クレームの優先・5分以内のための見張り・通知の二重送信防止・Gmail の取り込み位置・tick
begin;
create extension if not exists pgtap with schema extensions;
select plan(30);

-- ------------------------------------------------------------
-- クレームの優先
-- ------------------------------------------------------------
insert into public.inquiries (source, external_id, body, received_at, status, category, attempts, next_attempt_at) values
  ('line',  'p-old-rental',  '古い賃貸', now() - interval '50 seconds', 'failed', 'rental',    1, now() - interval '1 second'),
  ('gmail', 'p-new-complaint','新しい苦情', now() - interval '5 seconds',  'failed', 'complaint', 1, now() - interval '1 second'),
  ('line',  'p-unclassified', '未分類', now() - interval '40 seconds', 'pending', null,        0, now());

-- UPDATE ... RETURNING の返す順番は保証されないため、1件ずつ確保して優先順位を確かめる
select is((select external_id from public.claim_jobs(1, 120)), 'p-new-complaint', '1件目: 受信が新しくてもクレームを先に確保する');
select is((select external_id from public.claim_jobs(1, 120)), 'p-old-rental',    '2件目: クレームの次は受信が古い順');
select is((select external_id from public.claim_jobs(1, 120)), 'p-unclassified',  '3件目: 残りを確保する');

-- ------------------------------------------------------------
-- 受信から3分たったクレームは、再試行の待ち時間を無視して確保する
-- ------------------------------------------------------------
-- updated_at は前回の失敗の時刻（直接 insert するので、トリガーを通らずに指定できる）
insert into public.inquiries (source, external_id, body, received_at, status, category, attempts, next_attempt_at, updated_at) values
  ('line', 'o-complaint-waiting', '待機中の苦情',     now() - interval '200 seconds', 'failed', 'complaint', 3, now() + interval '4 minutes', now() - interval '90 seconds'),
  ('line', 'o-rental-waiting',    '待機中の賃貸',     now() - interval '200 seconds', 'failed', 'rental',    3, now() + interval '4 minutes', now() - interval '90 seconds'),
  ('line', 'o-complaint-recent',  '受信直後の苦情',   now() - interval '30 seconds',  'failed', 'complaint', 1, now() + interval '1 minute',  now() - interval '90 seconds'),
  ('line', 'o-complaint-justnow', '今失敗したばかりの苦情', now() - interval '200 seconds', 'failed', 'complaint', 2, now() + interval '1 minute', now() - interval '5 seconds');

create temporary table overdue_claim as select * from public.claim_jobs(10, 120, 180);
select results_eq(
  'select external_id from overdue_claim',
  $$values ('o-complaint-waiting')$$,
  '受信から3分を過ぎたクレームだけ、待ち時間を無視して確保する'
);
select ok(
  not exists (select 1 from overdue_claim where external_id = 'o-complaint-justnow'),
  '失敗から60秒たっていないクレームは、待ち時間を無視しない（同じ tick の中での連続した再試行を防ぐ）'
);

-- クレームの再試行の間隔は常に1分（3回目の失敗でも4分にならない）
select is(
  public.mark_failed((select id from overdue_claim), (select lock_token from overdue_claim), 'line_manager:http_500'),
  'failed',
  'クレームの失敗を記録できる'
);
select is(
  (select next_attempt_at from public.inquiries where external_id = 'o-complaint-waiting'),
  now() + interval '1 minute',
  'クレームの再試行は、何回目の失敗でも1分後'
);

-- ------------------------------------------------------------
-- 未通知の見張り（クレームと未分類）
-- ------------------------------------------------------------
insert into public.inquiries (source, external_id, body, received_at, status, category) values
  ('line',  'w-complaint-old',  '古い苦情',     now() - interval '4 minutes', 'classified', 'complaint'),
  ('gmail', 'w-unclassified',   '分類できない', now() - interval '5 minutes', 'pending',    null),
  ('line',  'w-rental-old',     '古い賃貸',     now() - interval '6 minutes', 'classified', 'rental'),
  ('line',  'w-complaint-new',  '新しい苦情',   now() - interval '1 minute',  'classified', 'complaint'),
  ('line',  'w-complaint-done', '通知済み苦情', now() - interval '9 minutes', 'notified',   'complaint'),
  ('line',  'w-complaint-dead', '諦めた苦情',   now() - interval '8 minutes', 'dead',       'complaint');
create temporary table watch as
  select external_id, received_at from public.overdue_unnotified(3) where external_id like 'w-%';
select results_eq(
  'select external_id from watch order by received_at',
  $$values ('w-complaint-dead'), ('w-unclassified'), ('w-complaint-old')$$,
  '3分を過ぎた未通知のクレーム・未分類・dead を古い順に返す'
);
select ok(not exists (select 1 from watch where external_id = 'w-rental-old'), 'クレーム以外の分類済みは含めない');
select ok(not exists (select 1 from watch where external_id = 'w-complaint-new'), '3分たっていないものは含めない');
select ok(not exists (select 1 from watch where external_id = 'w-complaint-done'), '通知済みは含めない');

-- ------------------------------------------------------------
-- 通知の二重送信防止
-- ------------------------------------------------------------
create temporary table target as select id from public.inquiries where external_id = 'w-complaint-old';

select is(public.begin_notification((select id from target), 'line_manager'), true, '初回は送信してよい');
select is(public.finish_notification((select id from target), 'line_manager', false, null, 'LINE 500'), true, '送信失敗を記録できる');
select is(public.begin_notification((select id from target), 'line_manager'), true, '失敗した通知は再送してよい');
select is(
  (select attempts from public.notifications where inquiry_id = (select id from target) and channel = 'line_manager'),
  2,
  '再送すると試行回数が増える'
);
select is(public.finish_notification((select id from target), 'line_manager', true, 'line-req-1'), true, '送信成功を記録できる');
select is(public.begin_notification((select id from target), 'line_manager'), false, '送信済みの通知は二度送らない');
select ok(
  (select status = 'sent' and sent_at is not null and last_error is null and external_ref = 'line-req-1'
     from public.notifications where inquiry_id = (select id from target) and channel = 'line_manager'),
  '送信済みの記録には送信時刻と外部IDが残る'
);
select is(public.begin_notification((select id from target), 'slack_alert'), true, '通知先が違えば別に送れる');
select is(public.begin_notification((select id from target), 'slack_review'), true, '「要確認」（slack_review）は未通知の警告（slack_alert）とは別に送れる');
select throws_ok(
  format($$select public.begin_notification(%L, 'email')$$, (select id from target)),
  '23514', null, '通知先は slack / line_manager / slack_review / slack_alert だけ'
);

-- ------------------------------------------------------------
-- Gmail の取り込み位置は後戻りしない
-- ------------------------------------------------------------
select is(public.advance_gmail_history('Inbox@Example.com', 1000), 1000::numeric, '初回の historyId を記録する');
select is(public.advance_gmail_history('inbox@example.com', 1500), 1500::numeric, '新しい historyId に進む');
select is(public.advance_gmail_history('inbox@example.com', 1200), 1500::numeric, '古い historyId では後戻りしない');
select is((select count(*)::int from public.gmail_sync_state), 1, 'メールアドレスは小文字で1件にまとめる');

select lives_ok(
  $$select public.record_gmail_watch('inbox@example.com', 900, now() + interval '7 days')$$,
  'watch の有効期限を記録できる'
);
select ok(
  (select last_history_id = 1500 and watch_expiration = now() + interval '7 days'
     from public.gmail_sync_state where email_address = 'inbox@example.com'),
  'watch の記録で取り込み位置は後戻りしない'
);

-- ------------------------------------------------------------
-- tick の呼び出し（Vault 未設定ならスキップし、通信しない）
-- ------------------------------------------------------------
select is(public.invoke_tick(), null, 'Vault が未設定なら invoke_tick は何もしない');

-- Vault に登録されていれば、pg_net の送信待ちに入る。
-- このテストは最後に rollback するため、送信待ちの行も消え、実際の通信は起きない。
-- 念のため、宛先は接続できないローカルのポートにしておく
select vault.create_secret('http://127.0.0.1:9/api/cron/tick', 'case5_tick_url');
select vault.create_secret('test-tick-secret-0123456789abcdefghij', 'case5_tick_secret');
create temporary table tick_call as select public.invoke_tick() as request_id;
select isnt((select request_id from tick_call), null, 'Vault が設定済みなら pg_net のリクエスト ID を返す');
select ok(
  (select q.url = 'http://127.0.0.1:9/api/cron/tick'
          and q.method = 'POST'
          and q.headers ->> 'Authorization' = 'Bearer test-tick-secret-0123456789abcdefghij'
          and q.timeout_milliseconds = 5000
     from net.http_request_queue q
    where q.id = (select request_id from tick_call)),
  'POST・Bearer トークン・タイムアウト5秒で送信待ちに入る'
);

select * from finish();
rollback;
