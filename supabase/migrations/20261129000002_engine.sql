-- Helpers, permission checks, the stock engine and every write RPC.
-- Clients never write tables directly (RLS gives SELECT only); every change goes through rpc_* below,
-- and every stock change goes through app.stock_post().

-- ---------- helpers ----------
create function app.today() returns date
language sql stable
as $$ select (now() at time zone 'Africa/Mogadishu')::date $$;

create function app.settings() returns jsonb
language sql immutable
as $$ select '{"usage_edit_minutes": 120, "expiry_alert_days": 60, "transit_reminder_days": 3}'::jsonb $$;

-- raise a coded error the client can translate: message = CODE, detail = explanation
create function app.err(p_code text, p_detail text default null) returns void
language plpgsql
as $$
begin
  raise exception using errcode = 'P0001', message = p_code, detail = coalesce(p_detail, '');
end $$;

create function app.me() returns public.profiles
language sql stable security definer
set search_path = ''
as $$ select p.* from public.profiles p where p.id = auth.uid() and p.is_active $$;

-- the caller's own location plus every location below it
create function app.scope_ids() returns setof bigint
language sql stable security definer
set search_path = ''
as $$
  with recursive tree as (
    select l.id from public.locations l
    join public.profiles p on p.location_id = l.id
    where p.id = auth.uid() and p.is_active
    union all
    select c.id from public.locations c join tree t on c.parent_id = t.id
  )
  select id from tree
$$;

create function app.in_scope(p_location bigint) returns boolean
language sql stable security definer
set search_path = ''
as $$ select exists (select 1 from app.scope_ids() s where s = p_location) $$;

create function app.role_perms(p_role public.user_role) returns text[]
language sql immutable
as $$
  select case p_role
    when 'ADMIN' then array[
      'receive.create', 'transfer.create', 'transfer.redistribute', 'distribution.create', 'request.create', 'request.approve',
      'usage.create', 'usage.edit', 'usage.late_entry', 'wastage.create', 'transaction.cancel', 'discrepancy.resolve',
      'stock.view', 'report.view', 'report.export', 'period.close', 'users.manage', 'settings.manage']
    when 'REGION' then array[
      'receive.create', 'transfer.create', 'transfer.redistribute', 'distribution.create', 'request.approve',
      'wastage.create', 'discrepancy.resolve', 'stock.view', 'report.view', 'report.export']
    when 'DCC' then array[
      'transfer.create', 'transfer.redistribute', 'request.create', 'request.approve', 'usage.late_entry',
      'wastage.create', 'discrepancy.resolve', 'stock.view', 'report.view', 'report.export']
    when 'FACILITY' then array[
      'request.create', 'usage.create', 'usage.edit', 'wastage.create', 'stock.view', 'report.view']
  end
$$;

-- role default, unless the administrator granted (true) or denied (false) it for this person
create function app.has_perm(p_code text) returns boolean
language sql stable security definer
set search_path = ''
as $$
  select coalesce(
    (select coalesce((p.permission_overrides ->> p_code)::boolean, p_code = any (app.role_perms(p.role)))
     from public.profiles p where p.id = auth.uid() and p.is_active),
    false)
$$;

create function app.require(p_code text) returns public.profiles
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.me();
begin
  if v_me.id is null then
    perform app.err('UNAUTHENTICATED', 'Sign in again.');
  end if;
  if not app.has_perm(p_code) then
    perform app.err('FORBIDDEN', format('Missing permission %s', p_code));
  end if;
  return v_me;
end $$;

create function app.new_ref(p_prefix text) returns text
language sql volatile
set search_path = ''
as $$ select p_prefix || '-' || to_char(app.today(), 'YYMM') || '-' || lpad(nextval('app.txn_ref_seq')::text, 5, '0') $$;

create function app.audit(p_action text, p_table text, p_record text, p_old jsonb, p_new jsonb) returns void
language sql volatile security definer
set search_path = ''
as $$ insert into public.audit_log (user_id, action, table_name, record_id, old, new) values (auth.uid(), p_action, p_table, p_record, p_old, p_new) $$;

create function app.ensure_period_open(p_date date) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_status public.period_status;
begin
  insert into public.periods (period) values (app.period_of(p_date)) on conflict do nothing;
  select status into v_status from public.periods where period = app.period_of(p_date);
  if v_status = 'CLOSED' then
    perform app.err('PERIOD_CLOSED', format('%s is closed', app.period_of(p_date)));
  end if;
end $$;

create function app.is_child(p_child bigint, p_parent bigint) returns boolean
language sql stable security definer
set search_path = ''
as $$ select exists (select 1 from public.locations where id = p_child and parent_id = p_parent and is_active) $$;

-- ---------- stock engine ----------
-- p_moves: [{location_id, batch_id, qty (+ in / - out), movement}]
-- Locks balances in (location, batch) order so concurrent posts cannot deadlock, refuses to go below zero,
-- writes the ledger and the balance in the same transaction.
create function app.stock_post(p_txn bigint, p_moves jsonb) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_date date;
  m record;
  v_cur int;
begin
  select tran_date into v_date from public.stock_transactions where id = p_txn;
  if v_date is null then
    perform app.err('NOT_FOUND', 'transaction');
  end if;
  perform app.ensure_period_open(v_date);

  for m in
    select (x ->> 'location_id')::bigint as loc,
           (x ->> 'batch_id')::bigint as bat,
           (x ->> 'movement')::public.movement as mv,
           sum((x ->> 'qty')::int)::int as q
    from jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) x
    group by 1, 2, 3
    having sum((x ->> 'qty')::int) <> 0
    order by 1, 2, 3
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

-- undo everything a transaction has posted so far (net per location x batch x movement)
create function app.stock_reverse(p_txn bigint) returns void
language plpgsql security definer
set search_path = ''
as $$
begin
  perform app.stock_post(p_txn, (
    select coalesce(jsonb_agg(jsonb_build_object('location_id', location_id, 'batch_id', batch_id, 'qty', -qty, 'movement', movement)), '[]'::jsonb)
    from public.stock_ledger where transaction_id = p_txn));
end $$;

-- take p_need of an item from a location, first-expiry lot first, and post it.
-- strict: not enough stock is an error. soft (accessories): take what exists, return the shortfall.
create function app.fefo_post(p_txn bigint, p_location bigint, p_item bigint, p_need int, p_movement public.movement, p_strict boolean)
returns int
language plpgsql security definer
set search_path = ''
as $$
declare
  r record;
  v_left int := p_need;
  v_take int;
  v_moves jsonb := '[]'::jsonb;
begin
  if p_need <= 0 then
    return 0;
  end if;
  -- lock the item's balances at this location in a fixed order first
  perform 1 from public.stock_balance sb join public.batches b on b.id = sb.batch_id
  where sb.location_id = p_location and b.item_id = p_item
  order by sb.batch_id
  for update of sb;

  for r in
    select sb.batch_id, sb.qty
    from public.stock_balance sb
    join public.batches b on b.id = sb.batch_id
    where sb.location_id = p_location and b.item_id = p_item and sb.qty > 0
    order by (b.expiry < app.today()), b.expiry, b.id
  loop
    exit when v_left <= 0;
    v_take := least(v_left, r.qty);
    v_moves := v_moves || jsonb_build_array(jsonb_build_object('location_id', p_location, 'batch_id', r.batch_id, 'qty', -v_take, 'movement', p_movement));
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 and p_strict then
    perform app.err('INSUFFICIENT_STOCK', json_build_object('location_id', p_location, 'item_id', p_item, 'short', v_left)::text);
  end if;
  perform app.stock_post(p_txn, v_moves);
  return greatest(v_left, 0);
end $$;

-- post the usage lines of a USAGE transaction: vaccine strict, accessories soft (shortfall recorded)
create function app.post_usage(p_txn bigint, p_location bigint, p_lines jsonb) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  l record;
  it public.items;
  rule record;
  v_vials int;
  v_need int;
  v_short int;
  v_shortfalls jsonb := '[]'::jsonb;
begin
  for l in
    select (x ->> 'item_id')::bigint as item_id,
           coalesce((x ->> 'good')::int, 0) as good,
           coalesce((x ->> 'waste_open_vial')::int, 0) as open_vial,
           coalesce((x ->> 'waste_vvm')::int, 0) as vvm,
           coalesce((x ->> 'waste_expired')::int, 0) as expired,
           coalesce((x ->> 'waste_broken')::int, 0) as broken
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x
  loop
    select * into it from public.items where id = l.item_id;
    if it.id is null or it.type <> 'ANTIGEN' then
      perform app.err('INVALID_ITEM', 'Usage is entered for antigens only');
    end if;
    if least(l.good, l.open_vial, l.vvm, l.expired, l.broken) < 0 then
      perform app.err('INVALID_QUANTITY', it.name);
    end if;
    continue when l.good + l.open_vial + l.vvm + l.expired + l.broken = 0;

    insert into public.usage_lines (transaction_id, item_id, good, waste_open_vial, waste_vvm, waste_expired, waste_broken)
    values (p_txn, l.item_id, l.good, l.open_vial, l.vvm, l.expired, l.broken);

    perform app.fefo_post(p_txn, p_location, l.item_id, l.good, 'USED', true);
    perform app.fefo_post(p_txn, p_location, l.item_id, l.open_vial, 'OPEN_VIAL_WASTE', true);
    perform app.fefo_post(p_txn, p_location, l.item_id, l.vvm + l.expired + l.broken, 'WASTAGE', true);

    -- VVM / expired / broken are unopened vials: they take no syringes or diluent
    v_vials := ceil((l.good + l.open_vial)::numeric / it.pack_size)::int;
    for rule in select * from public.item_accessory_rules where antigen_id = l.item_id loop
      v_need := ceil(rule.qty * case when rule.per = 'DOSE' then l.good else v_vials end)::int;
      v_short := app.fefo_post(p_txn, p_location, rule.accessory_id, v_need, 'USED', false);
      if v_short > 0 then
        v_shortfalls := v_shortfalls || jsonb_build_array(jsonb_build_object('item_id', rule.accessory_id, 'required', v_need, 'short', v_short));
      end if;
    end loop;
  end loop;

  update public.stock_transactions
  set meta = meta || jsonb_build_object('shortfalls', v_shortfalls)
  where id = p_txn;
end $$;

-- ---------- RPC: receive (region) ----------
-- p_lines: [{item_id, lot, expiry, vials, damaged}]
create function public.rpc_receive(p_lines jsonb, p_source text default null, p_reference text default null)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('receive.create');
  v_txn bigint;
  v_ref text := app.new_ref('RC');
  l record;
  it public.items;
  v_batch bigint;
  v_expiry date;
  v_qty int;
  v_moves jsonb := '[]'::jsonb;
begin
  if (select level from public.locations where id = v_me.location_id) <> 'REGION' then
    perform app.err('FORBIDDEN', 'Only the region store receives from outside');
  end if;
  if jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) = 0 then
    perform app.err('NO_LINES');
  end if;

  insert into public.stock_transactions (ref, type, status, tran_date, to_location_id, source, reference_no, created_by)
  values (v_ref, 'RECEIVE', 'POSTED', app.today(), v_me.location_id, p_source, p_reference, v_me.id)
  returning id into v_txn;

  for l in
    select (x ->> 'item_id')::bigint as item_id, upper(trim(x ->> 'lot')) as lot, (x ->> 'expiry')::date as expiry,
           (x ->> 'vials')::int as vials, coalesce((x ->> 'damaged')::boolean, false) as damaged
    from jsonb_array_elements(p_lines) x
  loop
    select * into it from public.items where id = l.item_id and is_active;
    if it.id is null then perform app.err('INVALID_ITEM'); end if;
    if coalesce(l.vials, 0) <= 0 or coalesce(l.lot, '') = '' or l.expiry is null then
      perform app.err('INVALID_LINE', it.name);
    end if;

    select id, expiry into v_batch, v_expiry from public.batches where item_id = it.id and lot = l.lot;
    if v_batch is null then
      insert into public.batches (item_id, lot, expiry) values (it.id, l.lot, l.expiry) returning id into v_batch;
    elsif v_expiry <> l.expiry then
      perform app.err('LOT_EXPIRY_MISMATCH', format('%s lot %s is recorded with expiry %s', it.name, l.lot, v_expiry));
    end if;

    v_qty := l.vials * it.pack_size;
    insert into public.stock_transaction_lines (transaction_id, batch_id, vials, quantity, condition, wastage_reason)
    values (v_txn, v_batch, l.vials, v_qty, case when l.damaged then 'DAMAGED' else 'GOOD' end::public.line_condition,
            case when l.damaged then 'BROKEN' end::public.wastage_reason);

    v_moves := v_moves || jsonb_build_array(jsonb_build_object('location_id', v_me.location_id, 'batch_id', v_batch, 'qty', v_qty, 'movement', 'RECEIVED'));
    if l.damaged then
      v_moves := v_moves || jsonb_build_array(jsonb_build_object('location_id', v_me.location_id, 'batch_id', v_batch, 'qty', -v_qty, 'movement', 'WASTAGE'));
    end if;
  end loop;

  perform app.stock_post(v_txn, v_moves);
  return v_ref;
end $$;

-- ---------- RPC: requests ----------
-- p_lines: [{item_id, vials}]
create function public.rpc_request_create(p_lines jsonb, p_note text default null)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('request.create');
  v_parent bigint;
  v_id bigint;
  v_ref text := app.new_ref('RQ');
begin
  select parent_id into v_parent from public.locations where id = v_me.location_id;
  if v_parent is null then perform app.err('NO_PARENT', 'The region has nobody to ask'); end if;
  if jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) = 0 then perform app.err('NO_LINES'); end if;

  insert into public.stock_requests (ref, from_location_id, to_location_id, note, requested_by)
  values (v_ref, v_me.location_id, v_parent, nullif(trim(p_note), ''), v_me.id)
  returning id into v_id;

  insert into public.stock_request_lines (request_id, item_id, requested_vials)
  select v_id, (x ->> 'item_id')::bigint, (x ->> 'vials')::int
  from jsonb_array_elements(p_lines) x
  where coalesce((x ->> 'vials')::int, 0) > 0;
  return v_ref;
end $$;

-- p_lines: [{item_id, vials}] approved amounts; p_reject = true rejects the whole request
create function public.rpc_request_decide(p_request bigint, p_lines jsonb default null, p_reject boolean default false, p_note text default null)
returns public.request_status
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('request.approve');
  rq public.stock_requests;
  v_status public.request_status;
begin
  select * into rq from public.stock_requests where id = p_request for update;
  if rq.id is null or rq.to_location_id <> v_me.location_id then perform app.err('NOT_FOUND', 'request'); end if;
  if rq.status <> 'PENDING' then perform app.err('ALREADY_DECIDED'); end if;

  if p_reject then
    v_status := 'REJECTED';
  else
    update public.stock_request_lines rl
    set approved_vials = least(rl.requested_vials, greatest(0, coalesce((
      select (x ->> 'vials')::int from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x where (x ->> 'item_id')::bigint = rl.item_id
    ), rl.requested_vials)))
    where rl.request_id = p_request;
    v_status := case when exists (select 1 from public.stock_request_lines where request_id = p_request and approved_vials < requested_vials)
                     then 'PARTIAL' else 'APPROVED' end;
  end if;

  update public.stock_requests
  set status = v_status, decided_by = v_me.id, decided_at = now(), note = coalesce(nullif(trim(p_note), ''), note)
  where id = p_request;
  perform app.audit('request.' || lower(v_status::text), 'stock_requests', rq.ref, null, null);
  return v_status;
end $$;

-- ---------- RPC: dispatch (transfer or redistribution) ----------
-- p_lines: [{batch_id, vials}]
-- transfer: from the caller to a direct child. A DCC needs an approved request from that child.
-- redistribution (p_from set): between two direct children of the caller.
create function public.rpc_dispatch(
  p_to bigint, p_lines jsonb, p_request bigint default null, p_from bigint default null,
  p_batch_ref uuid default null, p_remark text default null)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles;
  v_from bigint;
  v_type public.txn_type;
  v_out public.movement;
  v_txn bigint;
  v_ref text;
  rq public.stock_requests;
  l record;
  it public.items;
  v_qty int;
  v_moves jsonb := '[]'::jsonb;
begin
  if p_from is null then
    v_me := app.require('transfer.create');
    v_from := v_me.location_id;
    v_type := 'TRANSFER';
    v_out := 'TRANSFER_OUT';
    v_ref := app.new_ref('TR');
  else
    v_me := app.require('transfer.redistribute');
    v_from := p_from;
    v_type := 'REDISTRIBUTION';
    v_out := 'REDIST_OUT';
    v_ref := app.new_ref('RD');
    if not app.is_child(p_from, v_me.location_id) then perform app.err('NOT_YOUR_CHILD', 'from'); end if;
    if p_from = p_to then perform app.err('SAME_PLACE'); end if;
  end if;
  if not app.is_child(p_to, v_me.location_id) then perform app.err('NOT_YOUR_CHILD', 'to'); end if;

  if v_type = 'TRANSFER' then
    if p_request is not null then
      select * into rq from public.stock_requests where id = p_request for update;
      if rq.id is null or rq.to_location_id <> v_from or rq.from_location_id <> p_to or rq.status not in ('APPROVED', 'PARTIAL') then
        perform app.err('INVALID_REQUEST');
      end if;
    elsif v_me.role = 'DCC' then
      perform app.err('REQUEST_REQUIRED', 'A DCC sends to a facility only against an approved request');
    end if;
  end if;
  if jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) = 0 then perform app.err('NO_LINES'); end if;

  insert into public.stock_transactions (ref, type, status, tran_date, from_location_id, to_location_id, request_id, batch_ref, remark, dispatched_at, created_by)
  values (v_ref, v_type, 'DISPATCHED', app.today(), v_from, p_to, p_request, p_batch_ref, nullif(trim(p_remark), ''), now(), v_me.id)
  returning id into v_txn;

  for l in
    select (x ->> 'batch_id')::bigint as batch_id, (x ->> 'vials')::int as vials
    from jsonb_array_elements(p_lines) x
  loop
    continue when coalesce(l.vials, 0) <= 0;
    select i.* into it from public.items i join public.batches b on b.item_id = i.id where b.id = l.batch_id;
    if it.id is null then perform app.err('INVALID_BATCH'); end if;
    v_qty := l.vials * it.pack_size;
    insert into public.stock_transaction_lines (transaction_id, batch_id, vials, quantity) values (v_txn, l.batch_id, l.vials, v_qty);
    v_moves := v_moves || jsonb_build_array(jsonb_build_object('location_id', v_from, 'batch_id', l.batch_id, 'qty', -v_qty, 'movement', v_out));
  end loop;
  if jsonb_array_length(v_moves) = 0 then perform app.err('NO_LINES'); end if;

  perform app.stock_post(v_txn, v_moves);
  if p_request is not null then
    update public.stock_requests set status = 'DISPATCHED' where id = p_request;
  end if;
  return v_ref;
end $$;

-- ---------- RPC: confirm receipt ----------
-- p_lines: [{line_id, received_quantity, reason}] (doses). Lines left out count as fully received.
create function public.rpc_confirm(p_txn bigint, p_lines jsonb default '[]'::jsonb)
returns public.txn_status
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.me();
  t public.stock_transactions;
  ln record;
  v_got int;
  v_reason public.disc_reason;
  v_in public.movement;
  v_moves jsonb := '[]'::jsonb;
  v_short boolean := false;
begin
  if v_me.id is null then perform app.err('UNAUTHENTICATED'); end if;
  select * into t from public.stock_transactions where id = p_txn for update;
  if t.id is null or t.type not in ('TRANSFER', 'REDISTRIBUTION') then perform app.err('NOT_FOUND', 'transfer'); end if;
  if t.status <> 'DISPATCHED' then perform app.err('ALREADY_CONFIRMED'); end if;
  if t.to_location_id <> v_me.location_id and v_me.role <> 'ADMIN' then perform app.err('FORBIDDEN', 'Only the receiver confirms'); end if;
  v_in := case when t.type = 'TRANSFER' then 'TRANSFER_IN' else 'REDIST_IN' end;

  for ln in select * from public.stock_transaction_lines where transaction_id = p_txn order by id loop
    v_got := null;
    v_reason := null;
    select (x ->> 'received_quantity')::int, (x ->> 'reason')::public.disc_reason
    into v_got, v_reason
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x
    where (x ->> 'line_id')::bigint = ln.id;
    v_got := coalesce(v_got, ln.quantity);
    if v_got < 0 or v_got > ln.quantity then perform app.err('INVALID_QUANTITY', 'Received cannot be more than sent'); end if;

    update public.stock_transaction_lines set received_quantity = v_got where id = ln.id;
    if v_got > 0 then
      v_moves := v_moves || jsonb_build_array(jsonb_build_object('location_id', t.to_location_id, 'batch_id', ln.batch_id, 'qty', v_got, 'movement', v_in));
    end if;
    if v_got < ln.quantity then
      v_short := true;
      insert into public.transfer_discrepancies (line_id, reason) values (ln.id, coalesce(v_reason, 'MISSING'));
    end if;
  end loop;

  perform app.stock_post(p_txn, v_moves);
  update public.stock_transactions
  set status = case when v_short then 'RECEIVED_WITH_DIFF' else 'RECEIVED' end::public.txn_status,
      received_by = v_me.id, received_at = now()
  where id = p_txn;
  return case when v_short then 'RECEIVED_WITH_DIFF' else 'RECEIVED' end::public.txn_status;
end $$;

-- ---------- RPC: resolve a difference ----------
create function public.rpc_resolve_discrepancy(p_line bigint, p_resolution public.disc_resolution, p_note text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('discrepancy.resolve');
  d public.transfer_discrepancies;
  ln public.stock_transaction_lines;
  t public.stock_transactions;
  v_txn bigint;
  v_diff int;
begin
  select * into d from public.transfer_discrepancies where line_id = p_line for update;
  if d.line_id is null then perform app.err('NOT_FOUND', 'difference'); end if;
  if d.resolution <> 'PENDING' then perform app.err('ALREADY_RESOLVED'); end if;
  if p_resolution = 'PENDING' then perform app.err('INVALID_RESOLUTION'); end if;
  select * into ln from public.stock_transaction_lines where id = p_line;
  select * into t from public.stock_transactions where id = ln.transaction_id;
  if not (t.from_location_id = v_me.location_id or v_me.role = 'ADMIN'
          or exists (select 1 from public.locations where id = t.from_location_id and parent_id = v_me.location_id)) then
    perform app.err('FORBIDDEN', 'The sender or the administrator decides');
  end if;
  v_diff := ln.quantity - ln.received_quantity;

  if p_resolution in ('RETURNED', 'FOUND') then
    insert into public.stock_transactions (ref, type, status, tran_date, from_location_id, to_location_id, remark, created_by)
    values (app.new_ref('AD'), 'ADJUSTMENT', 'POSTED', app.today(), t.from_location_id, t.to_location_id,
            format('%s %s', t.ref, p_resolution), v_me.id)
    returning id into v_txn;
    perform app.stock_post(v_txn, jsonb_build_array(jsonb_build_object(
      'location_id', case when p_resolution = 'RETURNED' then t.from_location_id else t.to_location_id end,
      'batch_id', ln.batch_id, 'qty', v_diff,
      'movement', case when p_resolution = 'RETURNED' then 'ADJUSTMENT' else 'TRANSFER_IN' end)));
  end if;

  update public.transfer_discrepancies
  set resolution = p_resolution, resolved_by = v_me.id, resolved_at = now(), note = nullif(trim(p_note), '')
  where line_id = p_line;
  perform app.audit('discrepancy.resolve', 'transfer_discrepancies', t.ref, null, jsonb_build_object('resolution', p_resolution));
end $$;

-- ---------- RPC: daily usage ----------
-- p_lines: [{item_id, good, waste_open_vial, waste_vvm, waste_expired, waste_broken}]
-- Facility: today only, once. DCC late entry: p_facility (a child) and p_date (an earlier day in an open month).
create function public.rpc_usage_save(p_lines jsonb, p_facility bigint default null, p_date date default null)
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
    if not (app.is_child(p_facility, v_me.location_id) or v_me.role = 'ADMIN') then perform app.err('NOT_YOUR_CHILD'); end if;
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

create function public.rpc_usage_edit(p_txn bigint, p_lines jsonb)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('usage.edit');
  t public.stock_transactions;
begin
  select * into t from public.stock_transactions where id = p_txn for update;
  if t.id is null or t.type <> 'USAGE' or t.status = 'CANCELLED' or t.from_location_id <> v_me.location_id then
    perform app.err('NOT_FOUND', 'usage');
  end if;
  if t.edit_count >= 1 then perform app.err('EDIT_USED', 'Usage can be corrected once'); end if;
  if now() - t.created_at > make_interval(mins => (app.settings() ->> 'usage_edit_minutes')::int) then
    perform app.err('EDIT_WINDOW_EXPIRED');
  end if;

  perform app.audit('usage.edit', 'stock_transactions', t.ref,
    (select jsonb_agg(to_jsonb(u)) from public.usage_lines u where transaction_id = p_txn), p_lines);
  perform app.stock_reverse(p_txn);
  delete from public.usage_lines where transaction_id = p_txn;
  update public.stock_transactions set meta = '{}'::jsonb, edit_count = edit_count + 1 where id = p_txn;
  perform app.post_usage(p_txn, t.from_location_id, p_lines);
end $$;

-- ---------- RPC: wastage of a lot (any store) ----------
create function public.rpc_wastage(p_batch bigint, p_quantity int, p_reason public.wastage_reason)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('wastage.create');
  v_txn bigint;
  v_ref text := app.new_ref('WS');
begin
  if coalesce(p_quantity, 0) <= 0 then perform app.err('INVALID_QUANTITY'); end if;
  if p_reason <> 'EXPIRED' and (select expiry from public.batches where id = p_batch) <= app.today() then
    perform app.err('LOT_EXPIRED', 'An expired lot is wasted with the reason Expired');
  end if;
  insert into public.stock_transactions (ref, type, status, tran_date, from_location_id, created_by)
  values (v_ref, 'WASTAGE', 'POSTED', app.today(), v_me.location_id, v_me.id)
  returning id into v_txn;
  insert into public.stock_transaction_lines (transaction_id, batch_id, quantity, wastage_reason) values (v_txn, p_batch, p_quantity, p_reason);
  perform app.stock_post(v_txn, jsonb_build_array(jsonb_build_object('location_id', v_me.location_id, 'batch_id', p_batch, 'qty', -p_quantity, 'movement', 'WASTAGE')));
  return v_ref;
end $$;

-- ---------- RPC: cancel (administrator) ----------
create function public.rpc_cancel(p_txn bigint, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('transaction.cancel');
  t public.stock_transactions;
begin
  if coalesce(trim(p_reason), '') = '' then perform app.err('REASON_REQUIRED'); end if;
  select * into t from public.stock_transactions where id = p_txn for update;
  if t.id is null then perform app.err('NOT_FOUND', 'transaction'); end if;
  if t.status = 'CANCELLED' then perform app.err('ALREADY_CANCELLED'); end if;
  perform app.stock_reverse(p_txn);
  update public.stock_transactions set status = 'CANCELLED', remark = coalesce(remark || ' | ', '') || 'Cancelled: ' || trim(p_reason) where id = p_txn;
  perform app.audit('transaction.cancel', 'stock_transactions', t.ref, to_jsonb(t), jsonb_build_object('reason', p_reason, 'by', v_me.id));
end $$;

-- ---------- RPC: month closing ----------
create function public.rpc_period_close(p_period text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('period.close');
begin
  insert into public.periods (period) values (p_period) on conflict do nothing;
  update public.periods set status = 'CLOSED', closed_by = v_me.id, closed_at = now() where period = p_period and status = 'OPEN';
  perform app.audit('period.close', 'periods', p_period, null, null);
end $$;

create function public.rpc_period_reopen(p_period text, p_reason text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('period.close');
begin
  if coalesce(trim(p_reason), '') = '' then perform app.err('REASON_REQUIRED'); end if;
  update public.periods set status = 'OPEN', closed_by = null, closed_at = null where period = p_period;
  perform app.audit('period.reopen', 'periods', p_period, null, jsonb_build_object('reason', p_reason, 'by', v_me.id));
end $$;

-- ---------- invariant: ledger total must equal balance ----------
create function app.check_invariants()
returns table (location_id bigint, batch_id bigint, ledger_qty bigint, balance_qty int)
language sql stable security definer
set search_path = ''
as $$
  select coalesce(l.location_id, b.location_id), coalesce(l.batch_id, b.batch_id), coalesce(l.q, 0)::bigint, coalesce(b.qty, 0)
  from (select location_id, batch_id, sum(qty) as q from public.stock_ledger group by 1, 2) l
  full join public.stock_balance b on b.location_id = l.location_id and b.batch_id = l.batch_id
  where coalesce(l.q, 0) <> coalesce(b.qty, 0)
$$;
