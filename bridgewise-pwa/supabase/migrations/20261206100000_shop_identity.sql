-- OnRecord: shop details for buyers, and buyer reports about a shop.
-- Paste this whole file into the Supabase SQL Editor and click Run. Safe to run again.
-- Needs the shop link migration (20261204100000) to have been run first.
--
-- Only the app's own server routes touch these, with the service role key. Row Level
-- Security is on with NO policies, so the public anon key can read or write nothing.

do $$
begin
  if to_regclass('public.storefronts') is null then
    raise exception 'Run supabase/migrations/20261204100000_shop_link.sql first, then run this file.';
  end if;
end $$;

-- What the vendor chose to show about the shop: area and city, landmark, link, and the display switch.
-- It is what the vendor typed. OnRecord has not checked it.
alter table public.storefronts
  add column if not exists shop_info jsonb not null default '{}'::jsonb;

-- Reports from buyers. There is no admin screen: read them in the Supabase table editor
-- (Table editor > shop_reports) or in the SQL Editor with:
--   select r.created_at, r.reason, r.note, r.contact, u.email as vendor_email, s.business_name
--   from public.shop_reports r
--   left join public.app_users u on u.id = r.user_id
--   left join public.storefronts s on s.user_id = r.user_id
--   order by r.created_at desc;
create table if not exists public.shop_reports (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.app_users (id) on delete cascade,
  reason     text not null check (char_length(reason) <= 60),
  note       text not null default '' check (char_length(note) <= 500),
  contact    text not null default '' check (char_length(contact) <= 80),
  -- A hash, never the address itself.
  ip_hash    text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists shop_reports_user_idx on public.shop_reports (user_id, created_at desc);

alter table public.shop_reports enable row level security;
