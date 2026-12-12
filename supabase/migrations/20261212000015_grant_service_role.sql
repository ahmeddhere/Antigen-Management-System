-- The server's service-role client (lib/supabase/admin.ts) checks the caller's profile, creates and
-- deletes accounts and writes the audit log. Newer Supabase projects no longer give service_role the
-- default table grants, so it got "permission denied for table profiles" and every admin account
-- action answered FORBIDDEN, even for an administrator.
-- service_role is the server-only secret key and bypasses RLS by design; this restores Supabase's
-- standard grants for it. anon and authenticated keep the rights the earlier migrations set.

grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- tables, sequences and functions added by later migrations get the same grants
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
