-- OnRecord: a shop link name the vendor chooses (onrecord.shop/goodyshop). Paste this whole file into the
-- Supabase SQL Editor and click Run. Safe to run again. Needs the shop link migration (20261204100000) first.
--
-- Random links stay valid. The only change: a link name may now be as short as 3 characters.
-- The column is still unique, so two shops can never share a name.

do $$
begin
  if to_regclass('public.storefronts') is null then
    raise exception 'Run supabase/migrations/20261204100000_shop_link.sql first, then run this file.';
  end if;
end $$;

alter table public.storefronts drop constraint if exists storefronts_slug_check;
alter table public.storefronts add constraint storefronts_slug_check check (slug ~ '^[A-Za-z0-9_-]{3,64}$');
