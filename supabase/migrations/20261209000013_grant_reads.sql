-- Signed-in users read through RLS. The earlier migrations relied on Supabase's default table grants,
-- which newer projects no longer give, so every read from the app failed with 403 "permission denied"
-- (sign-in then looked like "no account": the profile could not be read).
-- Every public table has RLS and both views run with the caller's rights, so this grant exposes no row
-- the policies do not already allow. Writes stay RPC-only (20261129000003_security.sql revokes them).

grant usage on schema public to authenticated;
grant select on all tables in schema public to authenticated;

-- tables and views added by later migrations get the same read grant
alter default privileges in schema public grant select on tables to authenticated;
