-- Row level security, read views and grants.
-- Reads: a user sees their own place and everything below it. Writes: none directly (RPC only).

alter table public.locations enable row level security;
alter table public.profiles enable row level security;
alter table public.items enable row level security;
alter table public.item_accessory_rules enable row level security;
alter table public.batches enable row level security;
alter table public.stock_requests enable row level security;
alter table public.stock_request_lines enable row level security;
alter table public.stock_transactions enable row level security;
alter table public.stock_transaction_lines enable row level security;
alter table public.usage_lines enable row level security;
alter table public.transfer_discrepancies enable row level security;
alter table public.stock_ledger enable row level security;
alter table public.stock_balance enable row level security;
alter table public.periods enable row level security;
alter table public.report_remarks enable row level security;
alter table public.audit_log enable row level security;

-- reference data: every signed-in user reads it
create policy read_locations on public.locations for select to authenticated using (true);
create policy read_items on public.items for select to authenticated using (true);
create policy read_rules on public.item_accessory_rules for select to authenticated using (true);
create policy read_batches on public.batches for select to authenticated using (true);
create policy read_periods on public.periods for select to authenticated using (true);

-- people: yourself, everyone in your scope, everyone for the administrator
create policy read_profiles on public.profiles for select to authenticated
  using (id = (select auth.uid()) or app.in_scope(location_id) or app.has_perm('users.manage'));

-- stock, scoped by place
create policy read_balance on public.stock_balance for select to authenticated
  using (location_id in (select app.scope_ids()));
create policy read_ledger on public.stock_ledger for select to authenticated
  using (location_id in (select app.scope_ids()));
create policy read_transactions on public.stock_transactions for select to authenticated
  using (from_location_id in (select app.scope_ids()) or to_location_id in (select app.scope_ids()));
create policy read_lines on public.stock_transaction_lines for select to authenticated
  using (exists (select 1 from public.stock_transactions t where t.id = transaction_id));
create policy read_usage_lines on public.usage_lines for select to authenticated
  using (exists (select 1 from public.stock_transactions t where t.id = transaction_id));
create policy read_discrepancies on public.transfer_discrepancies for select to authenticated
  using (exists (select 1 from public.stock_transaction_lines l where l.id = line_id));
create policy read_requests on public.stock_requests for select to authenticated
  using (from_location_id in (select app.scope_ids()) or to_location_id in (select app.scope_ids()));
create policy read_request_lines on public.stock_request_lines for select to authenticated
  using (exists (select 1 from public.stock_requests r where r.id = request_id));
create policy read_remarks on public.report_remarks for select to authenticated
  using (location_id in (select app.scope_ids()));
create policy read_audit on public.audit_log for select to authenticated
  using (app.has_perm('users.manage'));

-- ---------- read views (run with the caller's rights, so RLS applies) ----------
create view public.v_stock with (security_invoker = true) as
select sb.location_id, l.code as location_code, l.name as location_name,
       b.item_id, i.code as item_code, i.name as item_name, i.type as item_type,
       sb.batch_id, b.lot, b.expiry, sb.qty as doses,
       round(sb.qty::numeric / i.pack_size, 1) as packs, i.pack_size, i.base_unit, i.pack_unit
from public.stock_balance sb
join public.locations l on l.id = sb.location_id
join public.batches b on b.id = sb.batch_id
join public.items i on i.id = b.item_id
where sb.qty > 0;

create view public.v_in_transit with (security_invoker = true) as
select t.id as transaction_id, t.ref, t.type, t.from_location_id, t.to_location_id, t.dispatched_at,
       ln.id as line_id, ln.batch_id, b.item_id, b.lot, b.expiry, ln.vials, ln.quantity as doses
from public.stock_transactions t
join public.stock_transaction_lines ln on ln.transaction_id = t.id
join public.batches b on b.id = ln.batch_id
where t.status = 'DISPATCHED';

-- ---------- grants ----------
-- the app schema is internal; RLS policies and views need a few of its functions
revoke all on all functions in schema app from public;
grant usage on schema app to authenticated;
grant execute on function app.scope_ids(), app.in_scope(bigint), app.has_perm(text), app.me(), app.today()
  to authenticated;

-- no direct writes from the browser, ever
revoke insert, update, delete, truncate on all tables in schema public from anon, authenticated;
revoke all on all tables in schema public from anon;

-- write RPCs: signed-in users only (each one checks permission and scope itself)
revoke execute on function
  public.rpc_receive(jsonb, text, text),
  public.rpc_request_create(jsonb, text),
  public.rpc_request_decide(bigint, jsonb, boolean, text),
  public.rpc_dispatch(bigint, jsonb, bigint, bigint, uuid, text),
  public.rpc_confirm(bigint, jsonb),
  public.rpc_resolve_discrepancy(bigint, public.disc_resolution, text),
  public.rpc_usage_save(jsonb, bigint, date),
  public.rpc_usage_edit(bigint, jsonb),
  public.rpc_wastage(bigint, int, public.wastage_reason),
  public.rpc_cancel(bigint, text),
  public.rpc_period_close(text),
  public.rpc_period_reopen(text, text)
from public, anon;
grant execute on function
  public.rpc_receive(jsonb, text, text),
  public.rpc_request_create(jsonb, text),
  public.rpc_request_decide(bigint, jsonb, boolean, text),
  public.rpc_dispatch(bigint, jsonb, bigint, bigint, uuid, text),
  public.rpc_confirm(bigint, jsonb),
  public.rpc_resolve_discrepancy(bigint, public.disc_resolution, text),
  public.rpc_usage_save(jsonb, bigint, date),
  public.rpc_usage_edit(bigint, jsonb),
  public.rpc_wastage(bigint, int, public.wastage_reason),
  public.rpc_cancel(bigint, text),
  public.rpc_period_close(text),
  public.rpc_period_reopen(text, text)
to authenticated;
