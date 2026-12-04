-- OnRecord: payment details on the shop link. Paste this whole file into the Supabase SQL Editor and click Run.
-- Safe to run again. Needs the shop link migration (20261204100000) to have been run first.
--
-- The accounts a vendor switched on for the shop link: bank name, account number and account name.
-- Nothing else. Only the app's own server routes read this, with the service role key.

do $$
begin
  if to_regclass('public.storefronts') is null then
    raise exception 'Run supabase/migrations/20261204100000_shop_link.sql first, then run this file.';
  end if;
end $$;

alter table public.storefronts
  add column if not exists pay_accounts jsonb not null default '[]'::jsonb;
