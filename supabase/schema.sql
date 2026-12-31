-- ─────────────────────────────────────────────────────────────────────────────
-- Subscriptions — source of truth for Pro access. Written ONLY by the server (the
-- Stripe webhook api/stripe-webhook.ts, using the service-role key). Clients can READ their own row
-- via RLS, never write it — so Pro status can't be faked from the browser.
--
-- HOW TO RUN: Supabase dashboard → SQL Editor → paste this → Run. (Idempotent.)
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.subscriptions (
  user_id             uuid primary key references auth.users(id) on delete cascade,
  status              text not null default 'free',   -- 'active' | 'cancelled' (PRO until current_period_end) | 'expired' | 'free'
  plan                text,                            -- 'monthly' | 'yearly' | 'admin'
  ls_subscription_id  text,                            -- historical name: now the Stripe sub_… id
  current_period_end  timestamptz,
  updated_at          timestamptz not null default now()
);

alter table public.subscriptions enable row level security;

-- Each user can read ONLY their own subscription row.
drop policy if exists "read own subscription" on public.subscriptions;
create policy "read own subscription" on public.subscriptions
  for select using (auth.uid() = user_id);

-- NB: no insert/update/delete policies on purpose → only the service role (the webhook)
-- can write. The anon/authenticated client can never modify a subscription.

-- ─────────────────────────────────────────────────────────────────────────────
-- CLOUD BACKUP of the player's progression. localStorage stays the source of
-- truth for instant, offline-first UX; these tables make the ACCOUNT portable —
-- a new phone (or a cleared browser) must not wipe someone's history, otherwise
-- a monthly subscription is impossible to defend.
--
-- Unlike `subscriptions` (server-only), these rows ARE written by the client:
-- they're the user's own data and carry no entitlement, so full RLS on
-- `auth.uid() = user_id` is the right boundary.
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.sessions (
  -- the client-side id (Date.now()) is kept so the same session is recognised
  -- across devices; uniqueness only has to hold PER USER.
  id         bigint      not null,
  user_id    uuid        not null references auth.users(id) on delete cascade,
  kind       text        not null check (kind in ('tournament', 'cash')),
  played_at  timestamptz not null default now(),
  title      text        not null default '',
  subtitle   text        not null default '',
  result_bb  numeric     not null default 0,
  currency   text,
  -- Only the most recent hands of a session are mirrored (see CLOUD_MAX_HANDS in
  -- historyStore.ts): full replays are the heavy part and the cheap part to lose.
  hands      jsonb       not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists sessions_user_kind_date_idx
  on public.sessions (user_id, kind, played_at desc);

create table if not exists public.perf_scores (
  user_id   uuid        not null references auth.users(id) on delete cascade,
  kind      text        not null check (kind in ('tournament', 'cash')),
  scored_at timestamptz not null,
  score     int         not null,
  grade     text        not null,
  decisions int         not null,
  primary key (user_id, kind, scored_at)   -- natural de-duplication across devices
);

alter table public.sessions    enable row level security;
alter table public.perf_scores enable row level security;

-- Own-rows-only, for every verb (the client is the author of this data).
do $$
declare t text;
begin
  foreach t in array array['sessions', 'perf_scores'] loop
    execute format('drop policy if exists "own rows select" on public.%I', t);
    execute format('create policy "own rows select" on public.%I for select using (auth.uid() = user_id)', t);
    execute format('drop policy if exists "own rows insert" on public.%I', t);
    execute format('create policy "own rows insert" on public.%I for insert with check (auth.uid() = user_id)', t);
    execute format('drop policy if exists "own rows update" on public.%I', t);
    execute format('create policy "own rows update" on public.%I for update using (auth.uid() = user_id) with check (auth.uid() = user_id)', t);
    execute format('drop policy if exists "own rows delete" on public.%I', t);
    execute format('create policy "own rows delete" on public.%I for delete using (auth.uid() = user_id)', t);
  end loop;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- FREEMIUM: the free player's daily Hand Trainer counters (lib/freemium.ts:
-- 8 hands / day, of which 2 in Barrel Mastery / Marrakech). Written by the client
-- (own rows, RLS) but the counters can only GO UP (trigger) and rows can't be
-- deleted — clearing the browser or switching device never hands out a fresh quota.
-- The days with hands > 0 also give the training streak (🔥 X jours).
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.daily_usage (
  user_id    uuid        not null references auth.users(id) on delete cascade,
  day        date        not null,                  -- the player's LOCAL calendar day
  hands      int         not null default 0,
  premium    int         not null default 0,        -- Barrel Mastery + Marrakech hands
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);
alter table public.daily_usage enable row level security;

drop policy if exists "usage select own" on public.daily_usage;
create policy "usage select own" on public.daily_usage for select using (auth.uid() = user_id);
drop policy if exists "usage insert own" on public.daily_usage;
create policy "usage insert own" on public.daily_usage for insert with check (auth.uid() = user_id);
drop policy if exists "usage update own" on public.daily_usage;
create policy "usage update own" on public.daily_usage for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
-- no delete policy on purpose

create or replace function public.daily_usage_monotonic() returns trigger language plpgsql set search_path = '' as $$
begin
  new.hands      := greatest(new.hands, old.hands);
  new.premium    := greatest(new.premium, old.premium);
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists daily_usage_monotonic on public.daily_usage;
create trigger daily_usage_monotonic before update on public.daily_usage
  for each row execute function public.daily_usage_monotonic();

-- ─────────────────────────────────────────────────────────────────────────────
-- API GRANTS. Recent Supabase projects no longer expose tables created in SQL to the
-- Data API automatically: without these, every call fails with "permission denied for
-- table …" (the Stripe webhook, the PRO status read, the cloud mirror). RLS above still
-- decides WHICH rows; these grants only allow the operations. Idempotent.
-- ─────────────────────────────────────────────────────────────────────────────
grant usage on schema public to authenticated, service_role;
-- subscriptions: the client only READS its row; only the server (webhook) writes.
grant select on public.subscriptions to authenticated;
grant select, insert, update, delete on public.subscriptions to service_role;
-- the player's own progression (RLS = own rows only)
grant select, insert, update, delete on public.sessions, public.perf_scores to authenticated, service_role;
-- daily quota: no delete for the client (counters only go up)
grant select, insert, update on public.daily_usage to authenticated;
grant select, insert, update, delete on public.daily_usage to service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- ADMIN / DEV ACCOUNTS: permanent PRO (status 'active', no end date). Put your own
-- login email(s) below, then run. Idempotent; the webhook never targets these rows
-- (only a Stripe checkout made FROM that account would carry its user_id).
-- ─────────────────────────────────────────────────────────────────────────────
insert into public.subscriptions (user_id, status, plan, current_period_end)
  select id, 'active', 'admin', null from auth.users
  where lower(email) in ('ton-email@exemple.com')
on conflict (user_id) do update set status = 'active', plan = 'admin', current_period_end = null, updated_at = now();

-- ─────────────────────────────────────────────────────────────────────────────
-- FIRST-PARTY ANALYTICS (owner back-office /admin → "Trafic & Activité").
-- Written ONLY by the server (api/track.ts & api/stripe-webhook.ts using service_role).
-- Read ONLY by api/admin.ts (strictly ADMIN_EMAIL). No client policies on purpose.
-- Uses an ephemeral sessionStorage visitor_id — no third-party cookies.
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.analytics_events (
  id           bigserial   primary key,
  created_at   timestamptz not null default now(),
  event        text        not null,
  path         text,
  visitor_id   text,
  user_id      uuid        references auth.users(id) on delete set null,
  referrer     text,
  utm_source   text,
  utm_medium   text,
  utm_campaign text,
  ref          text,
  country      text,
  device       text,
  meta         jsonb       not null default '{}'::jsonb
);
create index if not exists analytics_events_created_idx on public.analytics_events (created_at desc);
create index if not exists analytics_events_user_idx    on public.analytics_events (user_id, created_at desc);
create index if not exists analytics_events_event_idx   on public.analytics_events (event, created_at desc);
create index if not exists analytics_events_visitor_idx on public.analytics_events (visitor_id);
create unique index if not exists subscriptions_stripe_sub_uniq on public.subscriptions (ls_subscription_id) where ls_subscription_id is not null;

alter table public.analytics_events enable row level security;
grant select, insert, delete on public.analytics_events to service_role;
grant usage, select on sequence public.analytics_events_id_seq to service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- PLAY-MONEY WALLETS (unified Cash + Tournament bankroll, daily bonus streak, anti-broke rescue).
-- Own-row RLS: players read/sync their own fictive bankroll (no real-money value, no cashout).
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.wallets (
  user_id         uuid        primary key references auth.users(id) on delete cascade,
  balance         bigint      not null default 10000 check (balance >= 0),
  lifetime_profit bigint      not null default 0,
  last_bonus_day  date,
  bonus_streak    int         not null default 0 check (bonus_streak >= 0 and bonus_streak <= 7),
  last_rescue_day date,
  updated_at      timestamptz not null default now()
);
alter table public.wallets enable row level security;

drop policy if exists "wallet select own" on public.wallets;
create policy "wallet select own" on public.wallets for select using (auth.uid() = user_id);
drop policy if exists "wallet insert own" on public.wallets;
create policy "wallet insert own" on public.wallets for insert with check (auth.uid() = user_id);
drop policy if exists "wallet update own" on public.wallets;
create policy "wallet update own" on public.wallets for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, update on public.wallets to authenticated;
grant select, insert, update, delete on public.wallets to service_role;
