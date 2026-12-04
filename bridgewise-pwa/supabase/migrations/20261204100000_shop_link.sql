-- OnRecord private shop link: a vendor shares one link, a buyer opens it and sends an order.
-- Paste this whole file into the Supabase SQL Editor and click Run. Safe to run again.
--
-- Same rules as the accounts migration: only the app's own server routes touch these
-- tables, with the service role key. Row Level Security is on with NO policies, so
-- the public anon key can read or write nothing. Buyers never talk to Supabase.

-- Stop early with a clear message if the first file has not been run yet.
do $$
begin
  if to_regclass('public.app_users') is null then
    raise exception 'Run supabase/migrations/20261128100000_accounts_and_sync.sql first, then run this file.';
  end if;
end $$;

-- One link per vendor. The slug is a long random string, never the business name.
create table if not exists public.storefronts (
  user_id         uuid primary key references public.app_users (id) on delete cascade,
  slug            text not null unique check (slug ~ '^[A-Za-z0-9_-]{24,64}$'),
  enabled         boolean not null default false,
  business_name   text not null default '' check (char_length(business_name) <= 120),
  whatsapp_number text not null default '' check (char_length(whatsapp_number) <= 20),
  -- The published shop list: public fields only (name, price, sold out, types).
  -- Each entry also carries the product id the vendor's phone uses, so an order can
  -- be linked back. That id is never sent to buyers.
  items           jsonb not null default '[]'::jsonb,
  email_backup    boolean not null default false,
  updated_at      timestamptz not null default now(),
  rotated_at      timestamptz not null default now(),
  created_at      timestamptz not null default now()
);

-- Orders sent by buyers, waiting for the vendor's app to collect them.
create table if not exists public.buyer_orders (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.app_users (id) on delete cascade,
  code           text not null check (char_length(code) between 3 and 8),
  buyer_name     text not null check (char_length(buyer_name) between 1 and 120),
  buyer_phone    text not null default '' check (char_length(buyer_phone) <= 30),
  delivery_note  text not null default '' check (char_length(delivery_note) <= 600),
  -- [{ product_id, name, type, quantity, unit_price }]
  items          jsonb not null,
  total          bigint not null check (total >= 0),
  created_at     timestamptz not null default now(),
  -- Null until the vendor's app has received it.
  imported_at    timestamptz,
  -- A hash of the buyer's IP address (never the address) for rate limits.
  ip_hash        text not null
);
create index if not exists buyer_orders_inbox_idx on public.buyer_orders (user_id, created_at) where imported_at is null;
create index if not exists buyer_orders_purge_idx on public.buyer_orders (imported_at) where imported_at is not null;

-- Where to send a notification: one row per phone that turned notifications on.
create table if not exists public.push_subscriptions (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.app_users (id) on delete cascade,
  endpoint        text not null unique check (char_length(endpoint) <= 1000),
  p256dh          text not null,
  auth            text not null,
  device_id       text,
  created_at      timestamptz not null default now(),
  last_success_at timestamptz
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

-- Rate limits reuse public.rate_limits and public.hit_rate_limit() from the accounts migration.

alter table public.storefronts        enable row level security;
alter table public.buyer_orders       enable row level security;
alter table public.push_subscriptions enable row level security;
-- No policies on purpose: anon and authenticated get nothing.

revoke all on public.storefronts, public.buyer_orders, public.push_subscriptions from anon, authenticated;
grant select, insert, update, delete on public.storefronts, public.buyer_orders, public.push_subscriptions to service_role;
