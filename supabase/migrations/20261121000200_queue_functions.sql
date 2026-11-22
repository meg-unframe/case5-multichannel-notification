-- 案件5 マルチチャネル通知: キュー操作の関数
--
-- 共通方針
--   - security invoker（呼び出したロールの権限で動く）、search_path は空にしてスキーマ修飾する
--   - 実行できるのは service_role だけ
--   - 確保（claim）した処理だけが lock_token を使って結果を書き込める
--     （ロック期限切れで別の処理が取り直した後に、古い処理が上書きしないようにする）

-- ============================================================
-- 1. 登録（重複は無視して既存の ID を返す）
-- ============================================================
create or replace function public.enqueue_inquiry(
  p_source      text,
  p_external_id text,
  p_body        text,
  p_received_at timestamptz,
  p_sender      text default null,
  p_subject     text default null
)
returns table (inquiry_id uuid, inserted boolean)
language plpgsql
security invoker
set search_path = ''
as $$
begin
  insert into public.inquiries (source, external_id, sender, subject, body, received_at)
  values (p_source, p_external_id, p_sender, p_subject, p_body, p_received_at)
  on conflict on constraint inquiries_source_external_id_key do nothing
  returning id into inquiry_id;

  if inquiry_id is not null then
    inserted := true;
    return next;
    return;
  end if;

  select i.id into inquiry_id
  from public.inquiries i
  where i.source = p_source and i.external_id = p_external_id;

  inserted := false;
  return next;
end;
$$;

-- ============================================================
-- 2. 処理対象の確保
-- ============================================================
-- 確保の対象:
--   a. pending / failed で、再試行時刻を過ぎ、ロックされていないもの
--   b. processing / classified のままロック期限が切れたもの（処理が途中で止まった）
--   c. クレームと分かっていて、受信から p_complaint_overdue_seconds 秒たっても未通知のもの
--      （再試行の待ち時間を無視して優先的に取り直す。5分以内の通知を守るため）
-- 並び順: クレームを先に、その中では受信が古い順
create or replace function public.claim_jobs(
  p_limit                    integer default 10,
  p_lock_seconds             integer default 120,
  p_complaint_overdue_seconds integer default 180
)
returns setof public.inquiries
language sql
security invoker
set search_path = ''
as $$
  with candidates as (
    select i.id
    from public.inquiries i
    where (
        i.status in ('pending', 'failed')
        and i.next_attempt_at <= now()
        and (i.locked_until is null or i.locked_until < now())
      )
      or (
        i.status in ('processing', 'classified')
        and i.locked_until < now()
      )
      or (
        i.status = 'failed'
        and i.category = 'complaint'
        and i.received_at < now() - make_interval(secs => p_complaint_overdue_seconds)
        and (i.locked_until is null or i.locked_until < now())
      )
    order by (i.category = 'complaint') desc nulls last, i.received_at asc
    limit greatest(1, least(p_limit, 50))
    for update skip locked
  )
  update public.inquiries i
  set status       = 'processing',
      attempts     = i.attempts + 1,
      locked_until = now() + make_interval(secs => greatest(30, least(p_lock_seconds, 600))),
      lock_token   = gen_random_uuid()
  from candidates c
  where i.id = c.id
  returning i.*;
$$;

-- ============================================================
-- 3. 分類結果の記録
-- ============================================================
create or replace function public.record_classification(
  p_id         uuid,
  p_lock_token uuid,
  p_category   text,
  p_confidence real,
  p_reason     text
)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with updated as (
    update public.inquiries i
    set status        = 'classified',
        category      = p_category,
        confidence    = p_confidence,
        reason        = left(p_reason, 1000),
        classified_at = now()
    where i.id = p_id
      and i.lock_token = p_lock_token
      and i.status = 'processing'
    returning 1
  )
  select exists (select 1 from updated);
$$;

-- ============================================================
-- 4. 通知完了の記録
-- ============================================================
create or replace function public.mark_notified(
  p_id         uuid,
  p_lock_token uuid
)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with updated as (
    update public.inquiries i
    set status       = 'notified',
        notified_at  = now(),
        locked_until = null,
        lock_token   = null,
        last_error   = null
    where i.id = p_id
      and i.lock_token = p_lock_token
      and i.status in ('processing', 'classified')
      and i.category is not null
    returning 1
  )
  select exists (select 1 from updated);
$$;

-- ============================================================
-- 5. 失敗の記録（再試行の間隔: 1分 → 2分 → 4分 → 4分…、上限を超えたら dead）
-- ============================================================
-- 戻り値: 更新後の状態（'failed' / 'dead'）。lock_token が一致しなければ null
create or replace function public.mark_failed(
  p_id           uuid,
  p_lock_token   uuid,
  p_error        text,
  p_max_attempts integer default 5
)
returns text
language sql
security invoker
set search_path = ''
as $$
  update public.inquiries i
  set status          = case when i.attempts >= p_max_attempts then 'dead' else 'failed' end,
      next_attempt_at = now() + make_interval(mins => least(power(2, greatest(i.attempts, 1) - 1)::integer, 4)),
      locked_until    = null,
      lock_token      = null,
      last_error      = left(p_error, 1000)
  where i.id = p_id
    and i.lock_token = p_lock_token
    and i.status in ('processing', 'classified')
  returning i.status;
$$;

-- ============================================================
-- 6. 受信から一定時間たっても未通知のもの（クレーム、または未分類）
-- ============================================================
-- 未分類のものもクレームの可能性があるため含める。dead も通知されていないので含める
create or replace function public.overdue_unnotified(
  p_minutes integer default 3
)
returns setof public.inquiries
language sql
stable
security invoker
set search_path = ''
as $$
  select i.*
  from public.inquiries i
  where i.status <> 'notified'
    and (i.category = 'complaint' or i.category is null)
    and i.received_at < now() - make_interval(mins => p_minutes)
  order by i.received_at asc;
$$;

-- ============================================================
-- 7. 通知の送信開始・完了（同じ通知を二度送らない）
-- ============================================================
-- 戻り値: true なら送信してよい。すでに sent なら false
create or replace function public.begin_notification(
  p_inquiry_id uuid,
  p_channel    text
)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with upserted as (
    insert into public.notifications as n (inquiry_id, channel, status, attempts)
    values (p_inquiry_id, p_channel, 'pending', 1)
    on conflict on constraint notifications_inquiry_channel_key do update
      set attempts = n.attempts + 1,
          status   = 'pending'
      where n.status <> 'sent'
    returning 1
  )
  select exists (select 1 from upserted);
$$;

create or replace function public.finish_notification(
  p_inquiry_id   uuid,
  p_channel      text,
  p_ok           boolean,
  p_external_ref text default null,
  p_error        text default null
)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with updated as (
    update public.notifications n
    set status       = case when p_ok then 'sent' else 'failed' end,
        sent_at      = case when p_ok then now() else n.sent_at end,
        external_ref = coalesce(p_external_ref, n.external_ref),
        last_error   = case when p_ok then null else left(p_error, 1000) end
    where n.inquiry_id = p_inquiry_id
      and n.channel = p_channel
      and n.status = 'pending'
    returning 1
  )
  select exists (select 1 from updated);
$$;

-- ============================================================
-- 8. Gmail の取り込み位置（後戻りさせない）と watch の有効期限
-- ============================================================
create or replace function public.advance_gmail_history(
  p_email      text,
  p_history_id numeric
)
returns numeric
language sql
security invoker
set search_path = ''
as $$
  insert into public.gmail_sync_state as g (email_address, last_history_id)
  values (lower(p_email), p_history_id)
  on conflict (email_address) do update
    set last_history_id = greatest(g.last_history_id, excluded.last_history_id)
  returning g.last_history_id;
$$;

create or replace function public.record_gmail_watch(
  p_email      text,
  p_history_id numeric,
  p_expiration timestamptz
)
returns void
language sql
security invoker
set search_path = ''
as $$
  insert into public.gmail_sync_state as g (email_address, last_history_id, watch_expiration)
  values (lower(p_email), p_history_id, p_expiration)
  on conflict (email_address) do update
    set last_history_id  = coalesce(g.last_history_id, excluded.last_history_id),
        watch_expiration = excluded.watch_expiration;
$$;

-- ============================================================
-- 9. 実行権限（service_role のみ）
-- ============================================================
revoke execute on function
  public.enqueue_inquiry(text, text, text, timestamptz, text, text),
  public.claim_jobs(integer, integer, integer),
  public.record_classification(uuid, uuid, text, real, text),
  public.mark_notified(uuid, uuid),
  public.mark_failed(uuid, uuid, text, integer),
  public.overdue_unnotified(integer),
  public.begin_notification(uuid, text),
  public.finish_notification(uuid, text, boolean, text, text),
  public.advance_gmail_history(text, numeric),
  public.record_gmail_watch(text, numeric, timestamptz)
from public, anon, authenticated;

grant execute on function
  public.enqueue_inquiry(text, text, text, timestamptz, text, text),
  public.claim_jobs(integer, integer, integer),
  public.record_classification(uuid, uuid, text, real, text),
  public.mark_notified(uuid, uuid),
  public.mark_failed(uuid, uuid, text, integer),
  public.overdue_unnotified(integer),
  public.begin_notification(uuid, text),
  public.finish_notification(uuid, text, boolean, text, text),
  public.advance_gmail_history(text, numeric),
  public.record_gmail_watch(text, numeric, timestamptz)
to service_role;
