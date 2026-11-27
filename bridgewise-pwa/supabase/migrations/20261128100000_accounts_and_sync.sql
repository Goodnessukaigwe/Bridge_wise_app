-- OnRecord accounts and cloud sync.
-- Paste this whole file into the Supabase SQL Editor and click Run. Safe to run again.
--
-- Supabase is only the database here. Supabase Auth is NOT used: the app's own
-- Next.js routes do sign-up, log-in and email codes, and they are the only
-- thing that talks to this database (with the service role key). Row Level
-- Security is on for every table with NO policies, so the public anon key can
-- read or write nothing.

-- ── Remove the tables from the earlier backup design (they hold no real data) ──
drop table if exists public.sync_records cascade;
drop table if exists public.sync_accounts cascade;
drop table if exists public.auth_codes cascade;
drop function if exists public.sync_records_guard() cascade;

-- ── Accounts ──────────────────────────────────────────────────────────────────
create table if not exists public.app_users (
  id                uuid primary key default gen_random_uuid(),
  email             text not null unique check (email = lower(email) and char_length(email) between 3 and 254),
  password_hash     text not null,
  email_verified_at timestamptz,
  business_name     text,
  failed_attempts   int not null default 0,
  locked_until      timestamptz,
  created_at        timestamptz not null default now()
);

create table if not exists public.email_codes (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.app_users (id) on delete cascade,
  purpose    text not null check (purpose in ('verify', 'reset')),
  code_hash  text not null,              -- HMAC of the code; the code itself is never stored
  expires_at timestamptz not null,
  used_at    timestamptz,
  attempts   int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists email_codes_user_idx on public.email_codes (user_id, purpose, created_at desc);

create table if not exists public.refresh_tokens (
  id         uuid primary key,
  user_id    uuid not null references public.app_users (id) on delete cascade,
  family_id  uuid not null,              -- every rotation of one sign-in shares this; reuse revokes the family
  token_hash text not null,              -- SHA-256 of the secret half; the token itself is never stored
  device_id  text,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists refresh_tokens_user_idx on public.refresh_tokens (user_id);
create index if not exists refresh_tokens_family_idx on public.refresh_tokens (family_id);

-- Small fixed-window counters for rate limits (no Redis).
create table if not exists public.rate_limits (
  key          text primary key,
  window_start timestamptz not null,
  count        int not null
);

create or replace function public.hit_rate_limit(p_key text, p_limit int, p_window_seconds int)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  c int;
begin
  insert into public.rate_limits as r (key, window_start, count)
  values (p_key, now(), 1)
  on conflict (key) do update set
    count = case when r.window_start < now() - make_interval(secs => p_window_seconds) then 1 else r.count + 1 end,
    window_start = case when r.window_start < now() - make_interval(secs => p_window_seconds) then now() else r.window_start end
  returning count into c;
  return c <= p_limit;
end;
$$;

-- ── Synced stores: one table each ────────────────────────────────────────────
-- data       the record as the phone keeps it (jsonb)
-- version    +1 on every change on a phone
-- device_id  the phone that sent the last change
-- updated_at set by the trigger below from the server clock, so a phone with a
--            wrong clock cannot cause problems; phones pull by this
-- deleted_at set for deletions (tombstones), so a deleted record cannot come back
create or replace function public.set_sync_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array['sync_orders', 'sync_inventory', 'sync_ledger_entries', 'sync_customers', 'sync_business'] loop
    execute format($f$
      create table if not exists public.%1$I (
        user_id    uuid not null references public.app_users (id) on delete cascade,
        id         text not null check (id ~ '^[A-Za-z0-9_+-]{1,200}$'),
        data       jsonb,
        version    int not null check (version >= 1),
        device_id  text,
        updated_at timestamptz not null default clock_timestamp(),
        deleted_at timestamptz,
        primary key (user_id, id)
      );
      create index if not exists %1$s_pull_idx on public.%1$I (user_id, updated_at, id);
      drop trigger if exists %1$s_updated_at on public.%1$I;
      create trigger %1$s_updated_at before insert or update on public.%1$I
        for each row execute function public.set_sync_updated_at();
    $f$, t);
  end loop;
end $$;

-- ── Lock it down ─────────────────────────────────────────────────────────────
alter table public.app_users           enable row level security;
alter table public.email_codes         enable row level security;
alter table public.refresh_tokens      enable row level security;
alter table public.rate_limits         enable row level security;
alter table public.sync_orders         enable row level security;
alter table public.sync_inventory      enable row level security;
alter table public.sync_ledger_entries enable row level security;
alter table public.sync_customers      enable row level security;
alter table public.sync_business       enable row level security;
-- No policies are created on purpose: anon and authenticated get nothing.

revoke all on public.app_users, public.email_codes, public.refresh_tokens, public.rate_limits,
  public.sync_orders, public.sync_inventory, public.sync_ledger_entries, public.sync_customers, public.sync_business
  from anon, authenticated;
revoke all on function public.hit_rate_limit(text, int, int) from public, anon, authenticated;

-- This project does not grant new tables to the API roles automatically, so
-- give the server's service role exactly what the routes use.
grant select, insert, update, delete on public.app_users, public.email_codes, public.refresh_tokens, public.rate_limits,
  public.sync_orders, public.sync_inventory, public.sync_ledger_entries, public.sync_customers, public.sync_business
  to service_role;
grant execute on function public.hit_rate_limit(text, int, int) to service_role;
