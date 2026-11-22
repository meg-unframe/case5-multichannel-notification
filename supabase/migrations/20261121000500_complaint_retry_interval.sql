-- 案件5 マルチチャネル通知: クレームの再試行の間隔を修正
--
-- 不具合（フェーズ7のローカル通しテストで発見）
--   claim_jobs の条件 c（受信から3分を過ぎたクレームは再試行の待ち時間を無視して確保する）により、
--   通知が失敗し続けるクレームが、1回の tick の中で「確保 → 失敗 → すぐ確保」を繰り返し、
--   数秒で再試行の上限（5回）に達して dead になっていた（LINE への送信も5回連続で行われていた）。
--
-- 修正
--   1. mark_failed: クレームの再試行の間隔は常に1分（5分以内の通知を守るため）。ほかは従来どおり 1分 → 2分 → 4分
--   2. claim_jobs: 条件 c に「前回の更新から60秒以上たっていること」を加え、1件の再試行は最短でも1分に1回にする
--   関数の引数と戻り値は変えない（アプリ側の変更は不要）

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
      next_attempt_at = now() + case
                          when i.category = 'complaint' then interval '1 minute'
                          else make_interval(mins => least(power(2, greatest(i.attempts, 1) - 1)::integer, 4))
                        end,
      locked_until    = null,
      lock_token      = null,
      last_error      = left(p_error, 1000)
  where i.id = p_id
    and i.lock_token = p_lock_token
    and i.status in ('processing', 'classified')
  returning i.status;
$$;

create or replace function public.claim_jobs(
  p_limit                     integer default 10,
  p_lock_seconds              integer default 120,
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
        -- 受信から一定時間を過ぎたクレームは、再試行の待ち時間を無視して優先的に確保する。
        -- ただし前回の失敗から60秒以上たっているものに限る（同じ tick の中での連続した再試行を防ぐ）
        i.status = 'failed'
        and i.category = 'complaint'
        and i.received_at < now() - make_interval(secs => p_complaint_overdue_seconds)
        and i.updated_at <= now() - interval '60 seconds'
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

-- create or replace では権限は変わらないが、念のため明示する
revoke execute on function public.mark_failed(uuid, uuid, text, integer), public.claim_jobs(integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.mark_failed(uuid, uuid, text, integer), public.claim_jobs(integer, integer, integer)
  to service_role;
