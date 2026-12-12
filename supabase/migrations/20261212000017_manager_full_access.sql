-- Administrators and the region store ("managers") get full create / read / update / delete over
-- everything: master data, users, periods, and every stock document (receipts, transfers,
-- redistributions, usage, wastage) and request.
--
-- The ledger stays append only. "Edit" posts the difference between the old and new lines
-- (app.stock_repost); "delete" undoes it and marks it CANCELLED, which hides it from every
-- list. Either is refused with INSUFFICIENT_STOCK when it would take a store below zero (for example
-- deleting a receipt whose vials were sent out since), and with PERIOD_CLOSED in a closed month.

-- ---------- who is a manager ----------
create or replace function app.is_manager() returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce((select p.role in ('ADMIN', 'REGION') from public.profiles p where p.id = auth.uid() and p.is_active), false)
$$;
revoke all on function app.is_manager() from public;
grant execute on function app.is_manager() to authenticated;

-- ADMIN and REGION share one list (lib/session.tsx mirrors it with "*")
create or replace function app.role_perms(p_role public.user_role) returns text[]
language sql immutable
as $$
  select case p_role
    when 'ADMIN' then array[
      'receive.create', 'transfer.create', 'transfer.redistribute', 'distribution.create', 'request.create', 'request.approve',
      'request.edit', 'usage.create', 'usage.edit', 'usage.late_entry', 'wastage.create', 'transaction.cancel',
      'transaction.edit', 'transaction.delete', 'discrepancy.resolve', 'stock.view', 'report.view', 'report.export',
      'period.close', 'users.manage', 'settings.manage']
    when 'REGION' then array[
      'receive.create', 'transfer.create', 'transfer.redistribute', 'distribution.create', 'request.create', 'request.approve',
      'request.edit', 'usage.create', 'usage.edit', 'usage.late_entry', 'wastage.create', 'transaction.cancel',
      'transaction.edit', 'transaction.delete', 'discrepancy.resolve', 'stock.view', 'report.view', 'report.export',
      'period.close', 'users.manage', 'settings.manage']
    when 'DCC' then array[
      'transfer.create', 'transfer.redistribute', 'request.create', 'request.approve', 'usage.late_entry',
      'wastage.create', 'discrepancy.resolve', 'stock.view', 'report.view', 'report.export']
    when 'FACILITY' then array[
      'request.create', 'usage.create', 'usage.edit', 'wastage.create', 'stock.view', 'report.view']
  end
$$;

-- master data, users and periods: managers (was administrators only)
create or replace function app.require_admin() returns public.profiles
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.me();
begin
  if v_me.id is null then perform app.err('UNAUTHENTICATED'); end if;
  if v_me.role not in ('ADMIN', 'REGION') then perform app.err('FORBIDDEN', 'Administrators and the region store only'); end if;
  return v_me;
end $$;

-- Replace what a transaction posted with p_moves, as one net change: the old ledger rows are negated
-- and summed with the new moves per (location, batch, movement), so an edit only has to cover the
-- difference. Within one (location, batch) the additions are applied before the removals, so the
-- below-zero check sees the final balance. Same lock order as app.stock_post (location, batch).
create function app.stock_repost(p_txn bigint, p_moves jsonb) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_date date;
  m record;
  v_cur int;
begin
  select tran_date into v_date from public.stock_transactions where id = p_txn;
  if v_date is null then perform app.err('NOT_FOUND', 'transaction'); end if;
  perform app.ensure_period_open(v_date);

  for m in
    with moves as (
      select location_id as loc, batch_id as bat, movement as mv, -qty as q
      from public.stock_ledger where transaction_id = p_txn
      union all
      select (x ->> 'location_id')::bigint, (x ->> 'batch_id')::bigint, (x ->> 'movement')::public.movement, (x ->> 'qty')::int
      from jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) x
    )
    select loc, bat, mv, sum(q)::int as q
    from moves
    group by 1, 2, 3
    having sum(q) <> 0
    order by loc, bat, (sum(q) < 0), mv
  loop
    insert into public.stock_balance (location_id, batch_id, qty) values (m.loc, m.bat, 0) on conflict do nothing;
    select qty into v_cur from public.stock_balance where location_id = m.loc and batch_id = m.bat for update;
    if v_cur + m.q < 0 then
      perform app.err('INSUFFICIENT_STOCK', json_build_object('location_id', m.loc, 'batch_id', m.bat, 'available', v_cur, 'requested', -m.q)::text);
    end if;
    update public.stock_balance set qty = v_cur + m.q where location_id = m.loc and batch_id = m.bat;
    insert into public.stock_ledger (transaction_id, location_id, batch_id, qty, movement, tran_date)
    values (p_txn, m.loc, m.bat, m.q, m.mv, v_date);
  end loop;
end $$;
revoke all on function app.stock_repost(bigint, jsonb) from public;

-- a manager outside the region tree (none today) still cannot touch places it does not see
create function app.require_txn_scope(t public.stock_transactions) returns void
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if (select role from public.profiles where id = auth.uid()) = 'ADMIN' then return; end if;
  if not (coalesce(app.in_scope(t.from_location_id), false) or coalesce(app.in_scope(t.to_location_id), false)) then
    perform app.err('NOT_FOUND', 'transaction');
  end if;
end $$;

-- ---------- profile update: a manager keeps manager access to their own account ----------
create or replace function public.rpc_profile_update(p_id uuid, p_full_name text, p_phone text, p_role user_role, p_location_id bigint, p_is_active boolean default true)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.profiles;
  v_loc public.locations;
begin
  select * into v_old from public.profiles where id = p_id for update;
  if v_old.id is null then perform app.err('NOT_FOUND', 'user'); end if;
  if p_id = v_me.id and (not coalesce(p_is_active, true) or p_role is null or p_role not in ('ADMIN', 'REGION')) then
    perform app.err('SELF_LOCKOUT', 'You cannot remove your own manager access');
  end if;
  if coalesce(trim(p_full_name), '') = '' then perform app.err('NAME_REQUIRED'); end if;
  if length(trim(p_full_name)) > 100 then perform app.err('TOO_LONG', 'name'); end if;
  if nullif(trim(p_phone), '') is not null and trim(p_phone) !~ '^\+?[0-9 ()-]{6,20}$' then perform app.err('INVALID_PHONE'); end if;
  if p_role is null then perform app.err('INVALID_ROLE'); end if;
  select * into v_loc from public.locations where id = p_location_id;
  if v_loc.id is null then perform app.err('LOCATION_REQUIRED'); end if;
  if not v_loc.is_active and p_location_id is distinct from v_old.location_id then perform app.err('PARENT_INACTIVE'); end if;

  update public.profiles
  set full_name = trim(p_full_name), phone = nullif(trim(p_phone), ''), role = p_role, location_id = p_location_id,
      is_active = coalesce(p_is_active, true)
  where id = p_id;
  perform app.audit('user.update', 'profiles', v_old.email, to_jsonb(v_old),
    jsonb_build_object('role', p_role, 'location_id', p_location_id, 'is_active', p_is_active));
end $$;

-- ---------- confirm a delivery: a manager may accept on the receiver's behalf ----------
create or replace function public.rpc_confirm(p_txn bigint, p_lines jsonb default '[]'::jsonb)
returns txn_status
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.me();
  t public.stock_transactions;
  ln record;
  v_got int;
  v_in public.movement;
  v_moves jsonb := '[]'::jsonb;
begin
  if v_me.id is null then perform app.err('UNAUTHENTICATED'); end if;
  select * into t from public.stock_transactions where id = p_txn for update;
  if t.id is null or t.type not in ('TRANSFER', 'REDISTRIBUTION') then perform app.err('NOT_FOUND', 'transfer'); end if;
  if t.status <> 'DISPATCHED' then perform app.err('ALREADY_CONFIRMED'); end if;
  if t.to_location_id <> v_me.location_id and not app.is_manager() then perform app.err('FORBIDDEN', 'Only the receiver confirms'); end if;
  v_in := case when t.type = 'TRANSFER' then 'TRANSFER_IN' else 'REDIST_IN' end;

  for ln in select * from public.stock_transaction_lines where transaction_id = p_txn order by id loop
    v_got := null;
    select (x ->> 'received_quantity')::int
    into v_got
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x
    where (x ->> 'line_id')::bigint = ln.id;
    if v_got is not null and v_got <> ln.quantity then
      perform app.err('INVALID_QUANTITY', 'A delivery is accepted in full');
    end if;

    update public.stock_transaction_lines set received_quantity = ln.quantity where id = ln.id;
    if ln.quantity > 0 then
      v_moves := v_moves || jsonb_build_array(jsonb_build_object('location_id', t.to_location_id, 'batch_id', ln.batch_id, 'qty', ln.quantity, 'movement', v_in));
    end if;
  end loop;

  perform app.stock_post(p_txn, v_moves);
  update public.stock_transactions
  set status = 'RECEIVED'::public.txn_status, received_by = v_me.id, received_at = now()
  where id = p_txn;
  return 'RECEIVED'::public.txn_status;
end $$;

-- ---------- usage: a manager enters late usage for any facility ----------
create or replace function public.rpc_usage_save(p_lines jsonb, p_facility bigint default null, p_date date default null)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.me();
  v_facility bigint;
  v_date date := app.today();
  v_late boolean := false;
  v_txn bigint;
  v_ref text := app.new_ref('US');
begin
  if v_me.id is null then perform app.err('UNAUTHENTICATED'); end if;
  if p_facility is null or p_facility = v_me.location_id then
    perform app.require('usage.create');
    v_facility := v_me.location_id;
  else
    perform app.require('usage.late_entry');
    if not (app.is_child(p_facility, v_me.location_id) or app.is_manager()) then perform app.err('NOT_YOUR_CHILD'); end if;
    if p_date is null or p_date >= app.today() then perform app.err('INVALID_DATE', 'Late entry is for an earlier day'); end if;
    v_facility := p_facility;
    v_date := p_date;
    v_late := true;
  end if;
  if (select level from public.locations where id = v_facility) <> 'FACILITY' then
    perform app.err('FORBIDDEN', 'Usage is entered for a facility');
  end if;

  begin
    insert into public.stock_transactions (ref, type, status, tran_date, from_location_id, is_late_entry, created_by)
    values (v_ref, 'USAGE', 'POSTED', v_date, v_facility, v_late, v_me.id)
    returning id into v_txn;
  exception when unique_violation then
    perform app.err('USAGE_EXISTS', 'Usage for this day is already saved');
  end;

  perform app.post_usage(v_txn, v_facility, p_lines);
  return v_ref;
end $$;

-- a manager corrects any usage, any number of times, at any time (the facility: once, within the window)
create or replace function public.rpc_usage_edit(p_txn bigint, p_lines jsonb)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('usage.edit');
  v_mgr boolean := app.is_manager();
  t public.stock_transactions;
begin
  select * into t from public.stock_transactions where id = p_txn for update;
  if t.id is null or t.type <> 'USAGE' or t.status = 'CANCELLED' then perform app.err('NOT_FOUND', 'usage'); end if;
  if v_mgr then
    perform app.require_txn_scope(t);
  else
    if t.from_location_id <> v_me.location_id then perform app.err('NOT_FOUND', 'usage'); end if;
    if t.edit_count >= 1 then perform app.err('EDIT_USED', 'Usage can be corrected once'); end if;
    if now() - t.created_at > make_interval(mins => (app.settings() ->> 'usage_edit_minutes')::int) then
      perform app.err('EDIT_WINDOW_EXPIRED');
    end if;
  end if;

  perform app.audit('usage.edit', 'stock_transactions', t.ref,
    (select jsonb_agg(to_jsonb(u)) from public.usage_lines u where transaction_id = p_txn), p_lines);
  perform app.stock_reverse(p_txn);
  delete from public.usage_lines where transaction_id = p_txn;
  update public.stock_transactions set meta = '{}'::jsonb, edit_count = 1 where id = p_txn;
  perform app.post_usage(p_txn, t.from_location_id, p_lines);
end $$;

-- ---------- delete any stock document ----------
-- Undoes its stock and marks it CANCELLED. A transfer sent against a request puts the request back
-- to pending, so it shows again in the parent's "to approve" list and can be approved and sent again.
create function public.rpc_txn_delete(p_txn bigint, p_reason text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('transaction.delete');
  t public.stock_transactions;
  v_reason text := coalesce(nullif(trim(p_reason), ''), 'Deleted');
begin
  if length(v_reason) > 500 then perform app.err('TOO_LONG', 'reason'); end if;
  select * into t from public.stock_transactions where id = p_txn for update;
  if t.id is null then perform app.err('NOT_FOUND', 'transaction'); end if;
  perform app.require_txn_scope(t);
  if t.status = 'CANCELLED' then perform app.err('ALREADY_CANCELLED'); end if;

  perform app.stock_reverse(p_txn);
  update public.stock_transactions
  set status = 'CANCELLED', remark = left(coalesce(remark || ' | ', '') || 'Deleted: ' || v_reason, 1000)
  where id = p_txn;

  if t.request_id is not null
     and (select status from public.stock_requests where id = t.request_id) = 'DISPATCHED' then
    update public.stock_request_lines set approved_vials = null where request_id = t.request_id;
    update public.stock_requests set status = 'PENDING', decided_by = null, decided_at = null where id = t.request_id;
  end if;

  perform app.audit('transaction.delete', 'stock_transactions', t.ref,
    jsonb_build_object('txn', to_jsonb(t), 'lines', (select jsonb_agg(to_jsonb(l)) from public.stock_transaction_lines l where l.transaction_id = p_txn)),
    jsonb_build_object('reason', v_reason, 'by', v_me.id));
end $$;

-- ---------- edit a transfer / redistribution ----------
-- p_to: new destination (null keeps it). p_lines: [{batch_id, vials}] replaces every line.
-- p_received: true = taken in at the destination (RECEIVED), false = still on the way (DISPATCHED).
create function public.rpc_transfer_edit(p_txn bigint, p_lines jsonb, p_to bigint default null, p_received boolean default null, p_remark text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('transaction.edit');
  t public.stock_transactions;
  v_to bigint;
  v_received boolean;
  v_out public.movement;
  v_in public.movement;
  l record;
  b public.batches;
  it public.items;
  v_qty int;
  v_moves jsonb := '[]'::jsonb;
begin
  select * into t from public.stock_transactions where id = p_txn for update;
  if t.id is null or t.type not in ('TRANSFER', 'REDISTRIBUTION') then perform app.err('NOT_FOUND', 'transfer'); end if;
  perform app.require_txn_scope(t);
  if t.status = 'CANCELLED' then perform app.err('ALREADY_CANCELLED'); end if;

  v_to := coalesce(p_to, t.to_location_id);
  v_received := coalesce(p_received, t.status <> 'DISPATCHED');
  if v_to = t.from_location_id then perform app.err('SAME_PLACE'); end if;
  if not exists (select 1 from public.locations where id = v_to and is_active) then perform app.err('DESTINATION_REQUIRED'); end if;
  if v_me.role <> 'ADMIN' and not app.in_scope(v_to) then perform app.err('NOT_YOUR_CHILD', 'to'); end if;
  if length(coalesce(p_remark, '')) > 500 then perform app.err('TOO_LONG', 'remark'); end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then perform app.err('NO_LINES'); end if;
  if exists (select 1 from jsonb_array_elements(p_lines) x where coalesce((x ->> 'vials')::int, 0) > 0 group by x ->> 'batch_id' having count(*) > 1) then
    perform app.err('INVALID_LINE', 'A lot is listed twice');
  end if;

  perform app.audit('transfer.edit', 'stock_transactions', t.ref,
    jsonb_build_object('to', t.to_location_id, 'status', t.status,
      'lines', (select jsonb_agg(jsonb_build_object('batch_id', batch_id, 'vials', vials)) from public.stock_transaction_lines where transaction_id = p_txn)),
    jsonb_build_object('to', v_to, 'received', v_received, 'lines', p_lines));

  delete from public.stock_transaction_lines where transaction_id = p_txn;

  v_out := case when t.type = 'TRANSFER' then 'TRANSFER_OUT' else 'REDIST_OUT' end;
  v_in := case when t.type = 'TRANSFER' then 'TRANSFER_IN' else 'REDIST_IN' end;

  for l in
    select (x ->> 'batch_id')::bigint as batch_id, (x ->> 'vials')::int as vials
    from jsonb_array_elements(p_lines) x
  loop
    if l.vials is null or l.vials < 0 or l.vials > app.max_qty() then perform app.err('INVALID_QUANTITY'); end if;
    continue when l.vials = 0;
    select * into b from public.batches where id = l.batch_id;
    if b.id is null then perform app.err('INVALID_BATCH'); end if;
    select * into it from public.items where id = b.item_id;
    v_qty := l.vials * it.pack_size;
    insert into public.stock_transaction_lines (transaction_id, batch_id, vials, quantity, received_quantity)
    values (p_txn, l.batch_id, l.vials, v_qty, case when v_received then v_qty end);
    v_moves := v_moves || jsonb_build_array(jsonb_build_object('location_id', t.from_location_id, 'batch_id', l.batch_id, 'qty', -v_qty, 'movement', v_out));
    if v_received then
      v_moves := v_moves || jsonb_build_array(jsonb_build_object('location_id', v_to, 'batch_id', l.batch_id, 'qty', v_qty, 'movement', v_in));
    end if;
  end loop;
  if jsonb_array_length(v_moves) = 0 then perform app.err('NO_LINES'); end if;

  perform app.stock_repost(p_txn, v_moves);
  update public.stock_transactions
  set to_location_id = v_to,
      remark = coalesce(nullif(trim(p_remark), ''), remark),
      status = (case when v_received then 'RECEIVED' else 'DISPATCHED' end)::public.txn_status,
      received_by = case when v_received then coalesce(received_by, v_me.id) end,
      received_at = case when v_received then coalesce(received_at, now()) end
  where id = p_txn;
end $$;

-- ---------- edit a receipt (stock taken in from outside) ----------
-- p_lines: [{item_id, lot, expiry, vials, damaged}] like rpc_receive; replaces every line.
create function public.rpc_receive_edit(p_txn bigint, p_lines jsonb, p_source text default null, p_reference text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('transaction.edit');
  t public.stock_transactions;
  l record;
  it public.items;
  v_batch bigint;
  v_expiry date;
  v_qty int;
  v_source text;
  v_moves jsonb := '[]'::jsonb;
begin
  select * into t from public.stock_transactions where id = p_txn for update;
  if t.id is null or t.type <> 'RECEIVE' then perform app.err('NOT_FOUND', 'receipt'); end if;
  perform app.require_txn_scope(t);
  if t.status = 'CANCELLED' then perform app.err('ALREADY_CANCELLED'); end if;
  v_source := coalesce(nullif(trim(p_source), ''), t.source);
  if coalesce(v_source, '') = '' then perform app.err('SOURCE_REQUIRED'); end if;
  if length(v_source) > 100 or length(coalesce(p_reference, '')) > 100 then perform app.err('TOO_LONG'); end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then perform app.err('NO_LINES'); end if;

  perform app.audit('receive.edit', 'stock_transactions', t.ref,
    jsonb_build_object('source', t.source,
      'lines', (select jsonb_agg(jsonb_build_object('batch_id', batch_id, 'vials', vials)) from public.stock_transaction_lines where transaction_id = p_txn)),
    jsonb_build_object('source', v_source, 'lines', p_lines));

  delete from public.stock_transaction_lines where transaction_id = p_txn;

  for l in
    select (x ->> 'item_id')::bigint as item_id, upper(trim(x ->> 'lot')) as lot, (x ->> 'expiry')::date as expiry,
           (x ->> 'vials')::int as vials, coalesce((x ->> 'damaged')::boolean, false) as damaged
    from jsonb_array_elements(p_lines) x
  loop
    select * into it from public.items where id = l.item_id;
    if it.id is null then perform app.err('INVALID_ITEM'); end if;
    if coalesce(l.vials, 0) <= 0 or l.vials > app.max_qty() then perform app.err('INVALID_QUANTITY', it.name); end if;
    if coalesce(l.lot, '') = '' then perform app.err('LOT_REQUIRED', it.name); end if;
    if length(l.lot) > 40 then perform app.err('TOO_LONG', 'lot'); end if;
    if l.expiry is null then perform app.err('EXPIRY_REQUIRED', it.name); end if;

    select id, expiry into v_batch, v_expiry from public.batches where item_id = it.id and lot = l.lot;
    if v_batch is null then
      insert into public.batches (item_id, lot, expiry) values (it.id, l.lot, l.expiry) returning id into v_batch;
    elsif v_expiry <> l.expiry then
      perform app.err('LOT_EXPIRY_MISMATCH', format('%s lot %s is recorded with expiry %s', it.name, l.lot, v_expiry));
    end if;

    v_qty := l.vials * it.pack_size;
    insert into public.stock_transaction_lines (transaction_id, batch_id, vials, quantity, condition, wastage_reason)
    values (p_txn, v_batch, l.vials, v_qty, case when l.damaged then 'DAMAGED' else 'GOOD' end::public.line_condition,
            case when l.damaged then 'BROKEN' end::public.wastage_reason);
    v_moves := v_moves || jsonb_build_array(jsonb_build_object('location_id', t.to_location_id, 'batch_id', v_batch, 'qty', v_qty, 'movement', 'RECEIVED'));
    if l.damaged then
      v_moves := v_moves || jsonb_build_array(jsonb_build_object('location_id', t.to_location_id, 'batch_id', v_batch, 'qty', -v_qty, 'movement', 'WASTAGE'));
    end if;
  end loop;

  perform app.stock_repost(p_txn, v_moves);
  update public.stock_transactions
  set source = v_source, reference_no = coalesce(nullif(trim(p_reference), ''), reference_no)
  where id = p_txn;
end $$;

-- ---------- edit / delete a request ----------
-- p_lines: [{item_id, vials}] replaces the requested lines. An approved request stays approved for the
-- new amounts. A request already sent is changed through its transfer instead.
create function public.rpc_request_edit(p_request bigint, p_lines jsonb, p_note text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('request.edit');
  rq public.stock_requests;
  l record;
begin
  select * into rq from public.stock_requests where id = p_request for update;
  if rq.id is null or (v_me.role <> 'ADMIN' and not (app.in_scope(rq.from_location_id) or app.in_scope(rq.to_location_id))) then
    perform app.err('NOT_FOUND', 'request');
  end if;
  if rq.status = 'DISPATCHED' then perform app.err('REQUEST_DISPATCHED'); end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then perform app.err('NO_LINES'); end if;
  if length(coalesce(p_note, '')) > 500 then perform app.err('TOO_LONG', 'note'); end if;
  if exists (select 1 from jsonb_array_elements(p_lines) x group by x ->> 'item_id' having count(*) > 1) then
    perform app.err('INVALID_LINE', 'An item is listed twice');
  end if;
  for l in select (x ->> 'item_id')::bigint as item_id, (x ->> 'vials')::int as vials from jsonb_array_elements(p_lines) x loop
    if not exists (select 1 from public.items where id = l.item_id) then perform app.err('INVALID_ITEM'); end if;
    if coalesce(l.vials, 0) <= 0 or l.vials > app.max_qty() then perform app.err('INVALID_QUANTITY'); end if;
  end loop;

  perform app.audit('request.edit', 'stock_requests', rq.ref,
    (select jsonb_agg(to_jsonb(x)) from public.stock_request_lines x where x.request_id = p_request), p_lines);
  delete from public.stock_request_lines where request_id = p_request;
  insert into public.stock_request_lines (request_id, item_id, requested_vials, approved_vials)
  select p_request, (x ->> 'item_id')::bigint, (x ->> 'vials')::int,
         case when rq.status in ('APPROVED', 'PARTIAL') then (x ->> 'vials')::int end
  from jsonb_array_elements(p_lines) x;
  update public.stock_requests
  set note = coalesce(nullif(trim(p_note), ''), note),
      status = case when rq.status = 'PARTIAL' then 'APPROVED'::public.request_status else rq.status end
  where id = p_request;
end $$;

-- deletes the request and its lines; a transfer already sent against it is kept (and loses the link)
create function public.rpc_request_delete(p_request bigint)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('request.edit');
  rq public.stock_requests;
begin
  select * into rq from public.stock_requests where id = p_request for update;
  if rq.id is null or (v_me.role <> 'ADMIN' and not (app.in_scope(rq.from_location_id) or app.in_scope(rq.to_location_id))) then
    perform app.err('NOT_FOUND', 'request');
  end if;
  perform app.audit('request.delete', 'stock_requests', rq.ref,
    jsonb_build_object('request', to_jsonb(rq), 'lines', (select jsonb_agg(to_jsonb(x)) from public.stock_request_lines x where x.request_id = p_request)),
    jsonb_build_object('by', v_me.id));
  update public.stock_transactions set request_id = null where request_id = p_request;
  delete from public.stock_requests where id = p_request;
end $$;

-- ---------- grants: signed-in users only; each function checks permission and scope itself ----------
revoke execute on function
  app.require_txn_scope(public.stock_transactions),
  public.rpc_txn_delete(bigint, text),
  public.rpc_transfer_edit(bigint, jsonb, bigint, boolean, text),
  public.rpc_receive_edit(bigint, jsonb, text, text),
  public.rpc_request_edit(bigint, jsonb, text),
  public.rpc_request_delete(bigint)
from public, anon;
grant execute on function
  public.rpc_txn_delete(bigint, text),
  public.rpc_transfer_edit(bigint, jsonb, bigint, boolean, text),
  public.rpc_receive_edit(bigint, jsonb, text, text),
  public.rpc_request_edit(bigint, jsonb, text),
  public.rpc_request_delete(bigint)
to authenticated, service_role;
