-- 案件5 マルチチャネル通知: テーブル・制約・インデックス・RLS・権限
--
-- アクセス方針（案件3と同じ）
--   - テーブルと関数を使うのはサーバー側（service_role = Secret key）だけ
--   - ブラウザ側のロール（anon / authenticated）からは一切アクセスさせない
--   - RLS は有効にし、ポリシーは作らない（service_role は BYPASSRLS を持つ）

-- ============================================================
-- 1. updated_at を自動更新するトリガー関数
-- ============================================================
create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ============================================================
-- 2. 問い合わせ（キュー本体）
-- ============================================================
-- 状態の流れ:
--   pending → processing（確保済み）→ classified（分類済み）→ notified（通知済み）
--   失敗時は failed（next_attempt_at 以降に再試行）、上限回数を超えたら dead
create table public.inquiries (
  id              uuid        primary key default gen_random_uuid(),
  source          text        not null check (source in ('gmail', 'line')),
  external_id     text        not null check (char_length(external_id) between 1 and 512),
  sender          text        check (char_length(sender) <= 512),        -- LINE の userId またはメールアドレス
  subject         text        check (char_length(subject) <= 1000),
  body            text        not null check (char_length(body) between 1 and 20000),
  received_at     timestamptz not null,
  status          text        not null default 'pending'
                              check (status in ('pending', 'processing', 'classified', 'notified', 'failed', 'dead')),
  category        text        check (category in ('rental', 'sale', 'viewing', 'complaint')),
  confidence      real        check (confidence >= 0 and confidence <= 1),
  reason          text        check (char_length(reason) <= 1000),
  attempts        integer     not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  locked_until    timestamptz,
  lock_token      uuid,                                                  -- 確保した処理だけが結果を書き込めるようにする
  last_error      text        check (char_length(last_error) <= 1000),
  classified_at   timestamptz,
  notified_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint inquiries_source_external_id_key unique (source, external_id),
  constraint inquiries_category_required
    check (status not in ('classified', 'notified') or category is not null),
  constraint inquiries_lock_consistency
    check ((locked_until is null) = (lock_token is null))
);

comment on table public.inquiries is '案件5: Gmail・LINE から受け取った問い合わせのキュー';

-- 確保対象を探すためのインデックス（通知済みは対象外）
create index inquiries_claimable_idx
  on public.inquiries (next_attempt_at, received_at)
  where status <> 'notified';

-- 未通知のクレーム・未分類を見張るためのインデックス
create index inquiries_unnotified_received_idx
  on public.inquiries (received_at)
  where status <> 'notified';

create trigger inquiries_set_updated_at
  before update on public.inquiries
  for each row execute function public.set_updated_at();

-- ============================================================
-- 3. 通知の記録（同じ通知を二度送らない）
-- ============================================================
create table public.notifications (
  id           uuid        primary key default gen_random_uuid(),
  inquiry_id   uuid        not null references public.inquiries (id) on delete cascade,
  channel      text        not null check (channel in ('slack', 'line_manager', 'slack_alert')),
  status       text        not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts     integer     not null default 0 check (attempts >= 0),
  external_ref text        check (char_length(external_ref) <= 512),   -- Slack の ts など
  last_error   text        check (char_length(last_error) <= 1000),
  sent_at      timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint notifications_inquiry_channel_key unique (inquiry_id, channel),
  constraint notifications_sent_has_time check (status <> 'sent' or sent_at is not null)
);

comment on table public.notifications is '案件5: 問い合わせごと・通知先ごとの送信記録';

create trigger notifications_set_updated_at
  before update on public.notifications
  for each row execute function public.set_updated_at();

-- ============================================================
-- 4. Gmail の取り込み位置と watch の有効期限
-- ============================================================
create table public.gmail_sync_state (
  email_address    text          primary key check (email_address = lower(email_address)),
  last_history_id  numeric(20,0) check (last_history_id >= 0),   -- Gmail の historyId（符号なし64ビット）
  watch_expiration timestamptz,
  created_at       timestamptz   not null default now(),
  updated_at       timestamptz   not null default now()
);

comment on table public.gmail_sync_state is '案件5: Gmail の historyId と watch の有効期限';

create trigger gmail_sync_state_set_updated_at
  before update on public.gmail_sync_state
  for each row execute function public.set_updated_at();

-- ============================================================
-- 5. RLS（ポリシーは作らない = service_role 以外は全拒否）
-- ============================================================
alter table public.inquiries        enable row level security;
alter table public.notifications    enable row level security;
alter table public.gmail_sync_state enable row level security;

-- ============================================================
-- 6. 権限
-- ============================================================
-- Supabase の既定の権限付与を打ち消し、ブラウザ側ロールからは全権限を外す
revoke all on table public.inquiries, public.notifications, public.gmail_sync_state
  from public, anon, authenticated, service_role;

-- サーバー側には必要最小限だけ付与する（削除はしない設計）
grant select, insert, update on table public.inquiries, public.notifications, public.gmail_sync_state
  to service_role;

revoke execute on function public.set_updated_at() from public, anon, authenticated, service_role;
