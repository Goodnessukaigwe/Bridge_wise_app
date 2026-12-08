# OnRecord accounts and sync: setup

OnRecord keeps every record on the phone first (IndexedDB) and works fully offline.
Accounts and cloud sync add a copy online. Sign-up, log-in and email codes are
handled by OnRecord's own server routes; **Supabase is used only as the database**
(Supabase Auth is not used), and emails go out through Gmail.

## What you need to do

1. **Create a Supabase project** at supabase.com (any region near your users;
   `eu-west` is usually closest to Nigeria). The free plan is fine to start.
2. **Run the SQL.** In Supabase open **SQL Editor**, paste the whole of
   `supabase/migrations/20261128100000_accounts_and_sync.sql`, and click **Run**.
   It is safe to run again.
3. **Copy two values** from Supabase **Project Settings → API**:
   - the **Project URL** → `SUPABASE_URL`
   - the **service role key** (or the newer **secret key**, `sb_secret_…`) →
     `SUPABASE_SERVICE_ROLE_KEY`. Keep it secret. Never use the anon key here.
4. **Gmail app password.** Use a separate Gmail account for the app (vendors
   see it as the sender).
   - Google Account → **Security** → turn on **2-Step Verification**.
   - Go to <https://myaccount.google.com/apppasswords>, create one called
     "OnRecord", and copy the 16 letters → `GMAIL_APP_PASSWORD`.
   - The Gmail address → `GMAIL_USER`.
5. **Make a long random token secret** → `AUTH_JWT_SECRET`:
   `openssl rand -base64 48`
6. **Add the variables** below to `.env.local` (for your computer) **and** to
   Vercel → Project → Settings → Environment Variables (Production and
   Preview), then redeploy:

   | Name | Value |
   | --- | --- |
   | `SUPABASE_URL` | Supabase Project URL |
   | `SUPABASE_SERVICE_ROLE_KEY` | Supabase service role / secret key |
   | `AUTH_JWT_SECRET` | the random secret from step 5 |
   | `GMAIL_USER` | the Gmail address |
   | `GMAIL_APP_PASSWORD` | the 16-letter app password |
   | `MAIL_FROM_NAME` | `OnRecord` |

   None of these may start with `NEXT_PUBLIC_`. `.env.example` lists them with
   placeholders only.

## Safety rules the code follows

- The service role key, Gmail app password and token secret are read only in
  server routes (Node.js runtime). They are never sent to the browser, committed
  or logged.
- The browser never talks to Supabase. Row Level Security is on for every table
  with no policies, so the anon key can do nothing. Every sync request goes
  through `/api/sync/*`, which takes the account from the verified login token,
  never from the request.
- Passwords: Node's built-in scrypt with a random salt. Codes and refresh tokens
  are stored only as hashes.
- Codes last 15 minutes, allow 5 tries, and a new one can be sent once a minute.
  Log-in locks for 15 minutes after 5 wrong tries (unknown emails behave the
  same, so accounts cannot be discovered), and is also limited per IP address.
- Sessions: a 15-minute access token held in memory, and a 90-day refresh token
  in an httpOnly, Secure, SameSite=Strict cookie that rotates on every use.
  Reusing an old refresh token ends that whole sign-in. Resetting the password
  ends every sign-in.
- `/api/agent` and `/api/parse` need a signed-in vendor, so strangers cannot use
  the Gemini quota. If that fails, a pasted chat is saved as a pending draft.
- Gmail allows about 500 emails a day, so the server stops at 450 a day in total
  and 5 an hour per address.

## Product photos

**Run the SQL.** In Supabase **SQL Editor**, paste the whole of
`supabase/migrations/20261208100000_product_photos.sql` and click **Run**, before
or right after deploying. It makes the public `product-photos` storage bucket.
No new environment variables are needed. Without it, photos stay on the vendor's
phone as 'Waiting to upload'.

- Up to 3 photos per product, shared by its types. The phone shrinks each to
  1080 px JPEG (under 600 KB), which also drops location and camera details.
- Photos are saved on the phone first and uploaded through `/api/store/photo`
  when online. Buyers see only uploaded photos.
- The bucket is public: anyone with a photo's address can view it, even if the
  shop link is paused. Deleting the account deletes its photos.
- Known limit: removing a whole product leaves its files in storage until the
  account is deleted.

## How sync works

- Every change to orders, products, ledger entries, customers or business
  details gets a version number and goes into an outbox in the same database
  transaction (a Dexie middleware), so Confirm Sale, returns, restocks, deletes
  and the assistant all sync without changes to their code.
- The outbox is sent when the app opens, right after sign-in, when the network
  comes back, when the app returns to the foreground, a few seconds after a
  change, and every few minutes while open. Background Sync is not used
  (iPhone does not support it). Failed sends retry with a growing wait.
- Not synced: chat history, the floating button position, splash state and
  other per-phone settings. Daily statements are rebuilt on each phone from
  the ledger entries after every pull.
- Signing in on a new phone pulls everything. Signing in on a phone that
  already has records (including records from before accounts) uploads them
  into the account and merges; nothing local is deleted.

### Conflict rules

- **Ledger entries** are append-only and merge by union. An entry is never
  deleted and an older version never replaces a newer one.
- **Order status only moves forward:** pending → cancelled/expired → deleted
  pending → confirmed sale → refunded/returned. Confirmed beats pending, a
  return beats confirmed, and a cancelled or deleted pending order never
  overrides a confirmed one. A deleted pending order cannot come back from
  another phone.
- **Products, customers and business details:** the higher version wins; on
  equal versions the later write to the server wins (server time, not phone
  time).
- **Order numbers** such as `Chioma_2026-11-12_Ord004` can collide when two
  phones create orders offline. A collision (same number, different phone of
  origin) is detected and the later one is renumbered, with its ledger
  entries updated to match. Nothing is overwritten. Ledger numbers are handled
  the same way.

### Known limit: stock counts

If two phones sell the same product while both are offline, one change to the
count can be lost, because a product's count is one value. OnRecord does not
clamp or hide this: after each sync it flags products changed on two phones,
and any count below zero, as **"Please check these products"**, and the vendor
types the correct count. (Restock entries do not record a quantity, so the
count cannot be rebuilt from the ledger alone.)

## Still open

- **NDPR compliance review.** The privacy notice (`/privacy`) and terms
  (`/terms`) are plain-language placeholders. Retention periods, a data
  processing agreement with the processors (Supabase, Google Gemini, Gmail),
  where the database is hosted, and a contact for data requests still need a
  proper review under the Nigeria Data Protection Regulation.

## Shop link (buyers order from a link)

A vendor shares one private link (`/s/<long random string>`). A buyer opens it in
any phone browser, picks items and sends an order. It reaches the vendor as a
'Not paid yet' order, the buyer is handed over to WhatsApp, and the vendor is
notified. Stock and money change only when the vendor confirms the sale, exactly
as before.

### What you need to do

1. **Run the second SQL file.** In Supabase **SQL Editor**, paste the whole of
   `supabase/migrations/20261204100000_shop_link.sql` and click **Run**. It is
   safe to run again, and it needs the first file to have been run already. It
   adds `storefronts`, `buyer_orders` and `push_subscriptions`, with Row Level
   Security on and no policies, so only the server routes can use them.
2. **Make the push keys (only if you want notifications).** On your computer run:
   `npx web-push generate-vapid-keys`
   Then add these to `.env.local` and to Vercel (Production and Preview), and
   redeploy:

   | Name | Value |
   | --- | --- |
   | `VAPID_PUBLIC_KEY` | the **public** key from the command |
   | `VAPID_PRIVATE_KEY` | the **private** key (secret, server only) |
   | `VAPID_SUBJECT` | `mailto:` plus an address you read, for example `mailto:you@gmail.com` |

   Without these, the shop link, the WhatsApp hand-over and the in-app badge all
   still work. Only push notifications are off, and the setting says so.
3. Nothing else is needed. The link uses the domain the app is opened on.

### How it works

- The phone publishes only the public part of each product (name, price, 'sold
  out', types) to `/api/store/publish` whenever the link is on and something
  changed. Cost, stock counts and profit are never sent.
- `GET /api/store/<slug>` and `POST /api/store/<slug>/order` are public and rate
  limited (5 orders per 10 minutes per IP address per link, 100 a day per link;
  the numbers are in `src/lib/shop/config.ts`). An unknown, paused or replaced
  link all answer 'This link is not available'. The server works out every price
  and total from the published list; anything the buyer sends is ignored.
- Buyer names, phones and notes are never logged. Only a hash of the IP address
  is stored. Received orders are deleted from the server after 30 days.
- The vendor's app collects new orders from `/api/store/inbox` after every sync
  and creates them itself on the phone, then calls `/api/store/inbox/ack`. The
  server never writes into the phone's data. Collecting the same order twice
  does nothing, so a lost acknowledgement cannot make a duplicate.
- Push: a notification says only 'New order from <name>'. It never includes the
  buyer's phone or note, because it can show on a locked screen. Subscriptions
  that the push service reports as gone (404 or 410) are removed. A failed push
  or email never stops an order from being saved.
- The optional email backup sends one email for a batch of orders, at most one
  every 10 minutes per vendor. Orders that arrive inside that window are covered
  by the in-app badge and by push.
- On iPhone, push only works once OnRecord has been added to the Home Screen. The
  Account sheet shows the steps.

### Still open

- **NDPR review.** The buyer page tells buyers 'Your name and phone are shared
  with <business> to process your order'. A proper privacy review under the
  Nigeria Data Protection Regulation is still to be done before wide launch.
- If one vendor uses two phones at the same moment, both may collect the same
  new order before either has synced. After sync the app skips an order it already
  has, but a very tight race can still make one duplicate pending order, which
  the vendor can cancel.
