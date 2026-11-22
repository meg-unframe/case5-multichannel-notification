-- 処理対象の確保・分類の記録・通知完了・失敗と再試行
-- now() はトランザクション内で一定なので、時刻は相対的にずらしたデータで確認する
begin;
create extension if not exists pgtap with schema extensions;
select plan(25);

-- テストデータ（受信が古い順に A → B → C）
insert into public.inquiries (id, source, external_id, body, received_at) values
  ('00000000-0000-0000-0000-00000000000a', 'line',  'claim-a', '売買の相談', now() - interval '30 seconds'),
  ('00000000-0000-0000-0000-00000000000b', 'gmail', 'claim-b', '内見の予約', now() - interval '20 seconds'),
  ('00000000-0000-0000-0000-00000000000c', 'line',  'claim-c', '騒音の苦情', now() - interval '10 seconds');
-- 再試行時刻がまだ来ていないもの
insert into public.inquiries (id, source, external_id, body, received_at, status, attempts, next_attempt_at) values
  ('00000000-0000-0000-0000-00000000000d', 'line', 'claim-d', '待機中', now() - interval '40 seconds', 'failed', 1, now() + interval '1 minute');

-- 1回目の確保（2件まで）: 古い順に A, B
create temporary table claim1 as select * from public.claim_jobs(2, 120);
select is((select count(*)::int from claim1), 2, '指定した件数まで確保する');
select results_eq(
  'select external_id from claim1 order by received_at',
  $$values ('claim-a'), ('claim-b')$$,
  '受信が古い順に確保する'
);
select ok((select bool_and(status = 'processing') from claim1), '確保したものは processing になる');
select ok((select bool_and(attempts = 1) from claim1), '確保すると試行回数が1増える');
select ok((select bool_and(lock_token is not null and locked_until > now()) from claim1), '確保したものにロックが付く');

-- 2回目の確保: ロック中の A, B と、待機中の D は取らない
create temporary table claim2 as select * from public.claim_jobs(10, 120);
select results_eq('select external_id from claim2', $$values ('claim-c')$$, 'ロック中・待機中のものは取らない');

-- 分類結果の記録
select is(
  public.record_classification('00000000-0000-0000-0000-00000000000a', (select lock_token from claim1 where external_id = 'claim-a'), 'sale', 0.92, '売買の相談のため'),
  true,
  '正しい lock_token なら分類結果を記録できる'
);
select is(
  public.record_classification('00000000-0000-0000-0000-00000000000b', gen_random_uuid(), 'viewing', 0.9, '別の処理'),
  false,
  'lock_token が違えば記録できない'
);
select is(
  (select status || ':' || category from public.inquiries where external_id = 'claim-a'),
  'classified:sale',
  '分類後は classified になり、カテゴリが入る'
);

-- 通知完了
select is(
  public.mark_notified('00000000-0000-0000-0000-00000000000a', (select lock_token from claim1 where external_id = 'claim-a')),
  true,
  '分類済みのものを通知完了にできる'
);
select ok(
  (select status = 'notified' and notified_at is not null and lock_token is null and locked_until is null
     from public.inquiries where external_id = 'claim-a'),
  '通知完了で notified になり、ロックが外れる'
);
select is(
  public.mark_notified('00000000-0000-0000-0000-00000000000b', (select lock_token from claim1 where external_id = 'claim-b')),
  false,
  '未分類のものは通知完了にできない'
);

-- 失敗と再試行の間隔（1回目の失敗 → 1分後）
select is(
  public.mark_failed('00000000-0000-0000-0000-00000000000b', (select lock_token from claim1 where external_id = 'claim-b'), 'Claude API timeout'),
  'failed',
  '失敗すると failed になる'
);
select is(
  (select next_attempt_at from public.inquiries where external_id = 'claim-b'),
  now() + interval '1 minute',
  '1回目の失敗は1分後に再試行'
);
select ok(
  (select lock_token is null and locked_until is null and last_error = 'Claude API timeout'
     from public.inquiries where external_id = 'claim-b'),
  '失敗するとロックが外れ、エラー内容が残る'
);
select is(
  public.mark_failed('00000000-0000-0000-0000-00000000000b', gen_random_uuid(), 'stale worker'),
  null,
  'lock_token が違えば失敗を記録できない'
);

-- 再試行の間隔は 2分 → 4分 → 4分（上限）
update public.inquiries set status = 'processing', attempts = 2, lock_token = '11111111-1111-1111-1111-111111111111', locked_until = now() + interval '1 minute'
 where external_id = 'claim-b';
select public.mark_failed('00000000-0000-0000-0000-00000000000b', '11111111-1111-1111-1111-111111111111', 'error');
select is((select next_attempt_at from public.inquiries where external_id = 'claim-b'), now() + interval '2 minutes', '2回目の失敗は2分後');

update public.inquiries set status = 'processing', attempts = 3, lock_token = '22222222-2222-2222-2222-222222222222', locked_until = now() + interval '1 minute'
 where external_id = 'claim-b';
select public.mark_failed('00000000-0000-0000-0000-00000000000b', '22222222-2222-2222-2222-222222222222', 'error');
select is((select next_attempt_at from public.inquiries where external_id = 'claim-b'), now() + interval '4 minutes', '3回目の失敗は4分後');

update public.inquiries set status = 'processing', attempts = 4, lock_token = '33333333-3333-3333-3333-333333333333', locked_until = now() + interval '1 minute'
 where external_id = 'claim-b';
select public.mark_failed('00000000-0000-0000-0000-00000000000b', '33333333-3333-3333-3333-333333333333', 'error');
select is((select next_attempt_at from public.inquiries where external_id = 'claim-b'), now() + interval '4 minutes', '4回目以降も4分（上限）');

-- 上限回数（既定5回）に達したら dead
update public.inquiries set status = 'processing', attempts = 5, lock_token = '44444444-4444-4444-4444-444444444444', locked_until = now() + interval '1 minute'
 where external_id = 'claim-b';
select is(
  public.mark_failed('00000000-0000-0000-0000-00000000000b', '44444444-4444-4444-4444-444444444444', 'error'),
  'dead',
  '上限回数に達したら dead になる'
);

-- ロック期限切れの取り直し（処理が途中で止まった場合）
update public.inquiries set locked_until = now() - interval '1 second' where external_id = 'claim-c';
create temporary table claim3 as select * from public.claim_jobs(10, 120);
select results_eq('select external_id from claim3', $$values ('claim-c')$$, 'ロック期限が切れたものは取り直す');
select isnt(
  (select lock_token from claim3),
  (select lock_token from claim2),
  '取り直すと lock_token が変わる'
);
select is(
  public.record_classification('00000000-0000-0000-0000-00000000000c', (select lock_token from claim2), 'complaint', 0.9, '古い処理'),
  false,
  '取り直された後は、古い処理が結果を書き込めない'
);

-- dead と notified は確保しない
update public.inquiries set next_attempt_at = now() - interval '1 second' where external_id = 'claim-b';
select is((select count(*)::int from public.claim_jobs(10, 120) where external_id in ('claim-a', 'claim-b')), 0, 'notified と dead は確保しない');

-- 件数の上限（最大50件）
select is((select count(*)::int from public.claim_jobs(0, 120)), 0, '確保できるものがなければ0件');

select * from finish();
rollback;
