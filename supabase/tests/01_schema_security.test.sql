-- スキーマ・RLS・権限・拡張機能の確認
begin;
create extension if not exists pgtap with schema extensions;
select plan(25);

-- テーブル
select has_table('public', 'inquiries', 'inquiries テーブルがある');
select has_table('public', 'notifications', 'notifications テーブルがある');
select has_table('public', 'gmail_sync_state', 'gmail_sync_state テーブルがある');

-- RLS
select ok((select relrowsecurity from pg_class where oid = 'public.inquiries'::regclass), 'inquiries の RLS が有効');
select ok((select relrowsecurity from pg_class where oid = 'public.notifications'::regclass), 'notifications の RLS が有効');
select ok((select relrowsecurity from pg_class where oid = 'public.gmail_sync_state'::regclass), 'gmail_sync_state の RLS が有効');
select is((select count(*)::int from pg_policies where schemaname = 'public'), 0, 'RLS ポリシーは作っていない');

-- ブラウザ側ロールには一切の権限がない
select ok(
  not has_table_privilege('anon', 'public.inquiries', 'select,insert,update,delete,truncate,references,trigger'),
  'anon は inquiries に何の権限も持たない'
);
select ok(
  not has_table_privilege('authenticated', 'public.inquiries', 'select,insert,update,delete,truncate,references,trigger'),
  'authenticated は inquiries に何の権限も持たない'
);
select ok(
  not has_table_privilege('anon', 'public.notifications', 'select,insert,update,delete,truncate'),
  'anon は notifications に何の権限も持たない'
);
select ok(
  not has_table_privilege('authenticated', 'public.gmail_sync_state', 'select,insert,update,delete,truncate'),
  'authenticated は gmail_sync_state に何の権限も持たない'
);

-- service_role は必要最小限（削除・TRUNCATE はできない）
select ok(has_table_privilege('service_role', 'public.inquiries', 'select,insert,update'), 'service_role は inquiries を読み書きできる');
select ok(not has_table_privilege('service_role', 'public.inquiries', 'delete'), 'service_role は inquiries を削除できない');
select ok(not has_table_privilege('service_role', 'public.inquiries', 'truncate'), 'service_role は inquiries を TRUNCATE できない');

-- 関数の実行権限
select ok(
  has_function_privilege('service_role', 'public.claim_jobs(integer, integer, integer)', 'execute'),
  'service_role は claim_jobs を実行できる'
);
select ok(
  not has_function_privilege('anon', 'public.claim_jobs(integer, integer, integer)', 'execute'),
  'anon は claim_jobs を実行できない'
);
select ok(
  not has_function_privilege('authenticated', 'public.enqueue_inquiry(text, text, text, timestamptz, text, text)', 'execute'),
  'authenticated は enqueue_inquiry を実行できない'
);
select ok(
  not has_function_privilege('service_role', 'public.invoke_tick()', 'execute'),
  'invoke_tick は service_role からも実行できない（pg_cron 専用）'
);
select ok(
  not has_function_privilege('anon', 'public.invoke_tick()', 'execute'),
  'anon は invoke_tick を実行できない'
);

-- 関数は search_path を空にしている
select is(
  (select count(*)::int
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and not coalesce('search_path=""' = any (p.proconfig), false)),
  0,
  'public スキーマのすべての関数が search_path を空にしている'
);

-- 拡張機能
select has_extension('pg_cron', 'pg_cron が有効');
select has_extension('pg_net', 'pg_net が有効');

-- anon として実際にアクセスすると拒否される
set local role anon;
select throws_ok('select count(*) from public.inquiries', '42501', null, 'anon が inquiries を読むと権限エラー');
select throws_ok(
  $$select * from public.enqueue_inquiry('line', 'x', 'body', now())$$,
  '42501', null, 'anon が enqueue_inquiry を呼ぶと権限エラー'
);
reset role;

-- service_role として登録できる
set local role service_role;
select lives_ok(
  $$select * from public.enqueue_inquiry('line', 'schema-test-1', '本文', now())$$,
  'service_role は enqueue_inquiry を呼べる'
);
reset role;

select * from finish();
rollback;
