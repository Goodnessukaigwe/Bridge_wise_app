-- OnRecord cloud backup and multi-device sync (Phase 15).
--
-- The phone's IndexedDB (Dexie) stays the source of truth. This table is a
-- per-vendor mirror of five local stores, one row per local record, so the
-- local schema can change without a server migration.
--
-- Run once in the Supabase SQL Editor (or `supabase db push`).

create table if not exists public.sync_records (
  user_id    uuid    not null default auth.uid() references auth.users (id) on delete cascade,
  tbl        text    not null check (tbl in ('orders', 'inventory', 'ledger_entries', 'daily_statements', 'customers')),
  id         text    not null check (char_length(id) between 1 and 200),
  data       jsonb,
  -- Device clock (ms epoch) of the last local write. Drives last-write-wins.
  updated_at bigint  not null,
  deleted    boolean not null default false,
  -- Server clock of the last accepted write. Devices pull by this cursor.
  server_at  timestamptz not null default clock_timestamp(),
  primary key (user_id, tbl, id)
);

create index if not exists sync_records_pull_idx on public.sync_records (user_id, server_at);

alter table public.sync_records enable row level security;

drop policy if exists "own rows: select" on public.sync_records;
drop policy if exists "own rows: insert" on public.sync_records;
drop policy if exists "own rows: update" on public.sync_records;

create policy "own rows: select" on public.sync_records
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "own rows: insert" on public.sync_records
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own rows: update" on public.sync_records
  for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
-- No delete policy: devices send tombstones (deleted = true) instead.

-- Conflict rule, enforced here so every device agrees:
--   1. A confirmed sale (orders.ledger_committed = true) is never replaced by
--      an uncommitted copy of the same order, whatever the clocks say.
--   2. Otherwise the newer updated_at wins; an older or equal write is ignored.
-- An ignored write returns OLD, so server_at does not move and no device
-- re-pulls the row.
create or replace function public.sync_records_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if old.tbl = 'orders'
       and coalesce((old.data ->> 'ledger_committed')::boolean, false)
       and (new.deleted or not coalesce((new.data ->> 'ledger_committed')::boolean, false)) then
      return old;
    end if;
    if new.updated_at <= old.updated_at then
      return old;
    end if;
  end if;
  new.server_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists sync_records_guard on public.sync_records;
create trigger sync_records_guard
  before insert or update on public.sync_records
  for each row execute function public.sync_records_guard();
