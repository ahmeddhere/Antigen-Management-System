-- Live updates: the app listens for changes on these tables and reloads its data, so every screen
-- stays current without a refresh button (lib/session.tsx). Supabase only sends changes for tables in
-- the supabase_realtime publication; each user still receives only rows their RLS policies let them read.

do $$
declare
  t text;
begin
  foreach t in array array[
    'locations', 'profiles', 'items', 'item_accessory_rules', 'batches',
    'stock_requests', 'stock_transactions', 'stock_transaction_lines', 'transfer_discrepancies',
    'stock_ledger', 'stock_balance', 'periods', 'audit_log'
  ] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
