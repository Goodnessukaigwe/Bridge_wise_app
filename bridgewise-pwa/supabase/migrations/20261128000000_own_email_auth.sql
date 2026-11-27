-- Sign-in moves out of Supabase Auth. The app's own server emails a 6-digit
-- code (via Resend), checks it, and issues its own session. Supabase is only
-- the database now, and only the server (service_role / secret key) touches
-- it: row-level security is on with no policies, so the publishable key can
-- read or write nothing.
--
-- Safe to run after 20261127000000_sync_records.sql. Deletes no rows.

-- One row per vendor email.
create table if not exists public.sync_accounts (
  id         uuid primary key default gen_random_uuid(),
  email      text not null unique check (email = lower(email) and char_length(email) between 3 and 254),
  created_at timestamptz not null default now()
);
alter table public.sync_accounts enable row level security;

-- The pending code for an email. Only an HMAC of the code is stored.
create table if not exists public.auth_codes (
  email      text primary key,
  code_hash  text not null,
  expires_at timestamptz not null,
  attempts   int not null default 0,
  sent_at    timestamptz not null default now()
);
alter table public.auth_codes enable row level security;

-- sync_records: owner is now a sync_accounts row, not an auth.users row.
drop policy if exists "own rows: select" on public.sync_records;
drop policy if exists "own rows: insert" on public.sync_records;
drop policy if exists "own rows: update" on public.sync_records;
alter table public.sync_records drop constraint if exists sync_records_user_id_fkey;
alter table public.sync_records alter column user_id drop default;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'sync_records_account_fkey') then
    -- NOT VALID: leaves any rows from the old sign-in alone instead of failing.
    alter table public.sync_records
      add constraint sync_records_account_fkey
      foreign key (user_id) references public.sync_accounts (id) on delete cascade not valid;
  end if;
end $$;

-- Belt and braces: the browser-facing roles get no table access at all.
revoke all on public.sync_records, public.sync_accounts, public.auth_codes from anon, authenticated;
