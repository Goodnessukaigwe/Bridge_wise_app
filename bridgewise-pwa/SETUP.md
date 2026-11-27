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
