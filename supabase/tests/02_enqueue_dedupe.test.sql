-- 登録と重複の防止
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

create temporary table first_call  as select * from public.enqueue_inquiry('line', 'msg-001', '賃貸の空きはありますか', now() - interval '10 seconds', 'U-test', null);
create temporary table second_call as select * from public.enqueue_inquiry('line', 'msg-001', '同じメッセージの再送', now(), 'U-test', null);

select is((select inserted from first_call), true, '1回目は新規登録になる');
select is((select inserted from second_call), false, '同じ送信元・外部IDの2回目は新規登録にならない');
select is((select inquiry_id from second_call), (select inquiry_id from first_call), '2回目は既存の ID を返す');
select is((select count(*)::int from public.inquiries where external_id = 'msg-001'), 1, '重複して登録されない');
select is(
  (select body from public.inquiries where external_id = 'msg-001'),
  '賃貸の空きはありますか',
  '2回目の内容で上書きしない'
);

-- 送信元が違えば同じ外部IDでも別の問い合わせ
select is(
  (select inserted from public.enqueue_inquiry('gmail', 'msg-001', 'メールの本文', now(), 'a@example.com', '件名')),
  true,
  '送信元が違えば同じ外部IDでも登録できる'
);

-- 初期状態
select is((select status from public.inquiries where source = 'line' and external_id = 'msg-001'), 'pending', '登録直後は pending');
select is((select attempts from public.inquiries where source = 'line' and external_id = 'msg-001'), 0, '登録直後の試行回数は0');

-- 制約
select throws_ok(
  $$select * from public.enqueue_inquiry('email', 'x-1', '本文', now())$$,
  '23514', null, '送信元は gmail / line だけ'
);
select throws_ok(
  $$select * from public.enqueue_inquiry('line', 'x-2', '', now())$$,
  '23514', null, '本文が空なら登録できない'
);

select * from finish();
rollback;
