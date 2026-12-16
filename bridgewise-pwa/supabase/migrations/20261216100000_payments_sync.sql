-- OnRecord: partial payments. Paste this whole file into the Supabase SQL Editor and click Run.
-- Safe to run again. Needs the accounts and sync migration (20261128100000) to have been run first.
--
-- Payments are backed up like orders and ledger entries: one row per payment, per user.
-- They are append-only on the phone, so the server only ever adds them or marks them undone.

do $$
begin
  if to_regclass('public.app_users') is null then
    raise exception 'Run supabase/migrations/20261128100000_accounts_and_sync.sql first, then run this file.';
  end if;
end $$;

create table if not exists public.sync_payments (
  user_id    uuid not null references public.app_users (id) on delete cascade,
  id         text not null check (id ~ '^[A-Za-z0-9_+-]{1,200}$'),
  data       jsonb,
  version    int not null check (version >= 1),
  device_id  text,
  updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz,
  primary key (user_id, id)
);
create index if not exists sync_payments_pull_idx on public.sync_payments (user_id, updated_at, id);
drop trigger if exists sync_payments_updated_at on public.sync_payments;
create trigger sync_payments_updated_at before insert or update on public.sync_payments
  for each row execute function public.set_sync_updated_at();

alter table public.sync_payments enable row level security;
-- No policies on purpose: anon and authenticated get nothing.
revoke all on public.sync_payments from anon, authenticated;
grant select, insert, update, delete on public.sync_payments to service_role;
