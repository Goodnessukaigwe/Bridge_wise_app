-- This project does not grant new tables to the API roles automatically, so
-- the server's secret key (service_role) was refused too. Grant it exactly
-- what the /api/auth and /api/sync routes use. anon and authenticated (the
-- public key) still get nothing.
grant select, insert, update, delete on public.sync_records  to service_role;
grant select, insert, update, delete on public.sync_accounts to service_role;
grant select, insert, update, delete on public.auth_codes    to service_role;
