-- Validation pass: every rpc_* rejects bad input with a named error code (app.err) instead of a raw
-- constraint, cast or foreign-key error, so the screens can show a readable message.
-- Only functions are replaced here; no table or data changes.

-- the largest count one line may carry (vials or doses); keeps vials * pack_size far from int overflow
create or replace function app.max_qty()
returns int language sql immutable as $$ select 1000000 $$;

/* ---------------- usage lines ---------------- */
create or replace function app.post_usage(p_txn bigint, p_location bigint, p_lines jsonb)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  l record;
  it public.items;
begin
  if p_lines is not null and jsonb_typeof(p_lines) <> 'array' then perform app.err('INVALID_LINE'); end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x
    group by x ->> 'item_id' having count(*) > 1
  ) then
    perform app.err('INVALID_LINE', 'An item is listed twice');
  end if;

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
    if it.id is null then
      perform app.err('INVALID_ITEM', 'Unknown item');
    end if;
    if least(l.good, l.open_vial, l.vvm, l.expired, l.broken) < 0
       or l.good::bigint + l.open_vial + l.vvm + l.expired + l.broken > app.max_qty() then
      perform app.err('INVALID_QUANTITY', it.name);
    end if;
    -- only an antigen vial is opened and wasted after opening
    if it.type <> 'ANTIGEN' and l.open_vial > 0 then
      perform app.err('INVALID_QUANTITY', it.name);
    end if;
    continue when l.good + l.open_vial + l.vvm + l.expired + l.broken = 0;

    insert into public.usage_lines (transaction_id, item_id, good, waste_open_vial, waste_vvm, waste_expired, waste_broken)
    values (p_txn, l.item_id, l.good, l.open_vial, l.vvm, l.expired, l.broken);

    perform app.fefo_post(p_txn, p_location, l.item_id, l.good, 'USED', true);
    perform app.fefo_post(p_txn, p_location, l.item_id, l.open_vial, 'OPEN_VIAL_WASTE', true);
    perform app.fefo_post(p_txn, p_location, l.item_id, l.vvm + l.expired + l.broken, 'WASTAGE', true);
  end loop;
end $$;

/* ---------------- wastage ---------------- */
create or replace function public.rpc_wastage(p_batch bigint, p_quantity integer, p_reason wastage_reason)
returns text
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require('wastage.create');
  v_txn bigint;
  v_ref text := app.new_ref('WS');
  b public.batches;
  it public.items;
begin
  if p_reason is null then perform app.err('REASON_REQUIRED'); end if;
  select * into b from public.batches where id = p_batch;
  if b.id is null then perform app.err('NOT_FOUND', 'lot'); end if;
  select * into it from public.items where id = b.item_id;
  if coalesce(p_quantity, 0) <= 0 or p_quantity > app.max_qty() then perform app.err('INVALID_QUANTITY'); end if;
  -- closed vials only: whole packs
  if p_quantity % it.pack_size <> 0 then
    perform app.err('INVALID_QUANTITY', format('Whole vials only: %s doses each', it.pack_size));
  end if;
  if p_reason <> 'EXPIRED' and b.expiry <= app.today() then
    perform app.err('LOT_EXPIRED', 'An expired lot is wasted with the reason Expired');
  end if;
  if p_reason = 'EXPIRED' and b.expiry > app.today() then
    perform app.err('LOT_NOT_EXPIRED', format('Lot %s expires on %s', b.lot, b.expiry));
  end if;
  insert into public.stock_transactions (ref, type, status, tran_date, from_location_id, created_by)
  values (v_ref, 'WASTAGE', 'POSTED', app.today(), v_me.location_id, v_me.id)
  returning id into v_txn;
  insert into public.stock_transaction_lines (transaction_id, batch_id, quantity, wastage_reason) values (v_txn, p_batch, p_quantity, p_reason);
  -- stock_post refuses to take more than the lot holds here (INSUFFICIENT_STOCK)
  perform app.stock_post(v_txn, jsonb_build_array(jsonb_build_object('location_id', v_me.location_id, 'batch_id', p_batch, 'qty', -p_quantity, 'movement', 'WASTAGE')));
  return v_ref;
end $$;

/* ---------------- requests ---------------- */
create or replace function public.rpc_request_create(p_lines jsonb, p_note text default null)
returns text
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require('request.create');
  v_parent bigint;
  v_id bigint;
  v_ref text := app.new_ref('RQ');
  l record;
begin
  select parent_id into v_parent from public.locations where id = v_me.location_id;
  if v_parent is null then perform app.err('NO_PARENT', 'The region has nobody to ask'); end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then perform app.err('NO_LINES'); end if;
  if length(coalesce(p_note, '')) > 500 then perform app.err('TOO_LONG', 'note'); end if;
  if exists (select 1 from jsonb_array_elements(p_lines) x group by x ->> 'item_id' having count(*) > 1) then
    perform app.err('INVALID_LINE', 'An item is listed twice');
  end if;
  for l in select (x ->> 'item_id')::bigint as item_id, (x ->> 'vials')::int as vials from jsonb_array_elements(p_lines) x loop
    if not exists (select 1 from public.items where id = l.item_id and is_active) then perform app.err('INVALID_ITEM'); end if;
    if coalesce(l.vials, 0) <= 0 or l.vials > app.max_qty() then perform app.err('INVALID_QUANTITY'); end if;
  end loop;

  insert into public.stock_requests (ref, from_location_id, to_location_id, note, requested_by)
  values (v_ref, v_me.location_id, v_parent, nullif(trim(p_note), ''), v_me.id)
  returning id into v_id;

  insert into public.stock_request_lines (request_id, item_id, requested_vials)
  select v_id, (x ->> 'item_id')::bigint, (x ->> 'vials')::int
  from jsonb_array_elements(p_lines) x;
  return v_ref;
end $$;

create or replace function public.rpc_request_decide(p_request bigint, p_lines jsonb default null, p_reject boolean default false, p_note text default null)
returns request_status
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require('request.approve');
  rq public.stock_requests;
  v_status public.request_status;
begin
  select * into rq from public.stock_requests where id = p_request for update;
  if rq.id is null or rq.to_location_id <> v_me.location_id then perform app.err('NOT_FOUND', 'request'); end if;
  if rq.status <> 'PENDING' then perform app.err('ALREADY_DECIDED'); end if;
  if length(coalesce(p_note, '')) > 500 then perform app.err('TOO_LONG', 'note'); end if;

  if coalesce(p_reject, false) then
    v_status := 'REJECTED';
  else
    if exists (select 1 from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x where (x ->> 'vials')::int < 0) then
      perform app.err('INVALID_QUANTITY');
    end if;
    update public.stock_request_lines rl
    set approved_vials = least(rl.requested_vials, coalesce((
      select (x ->> 'vials')::int from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x where (x ->> 'item_id')::bigint = rl.item_id
    ), rl.requested_vials))
    where rl.request_id = p_request;
    if not exists (select 1 from public.stock_request_lines where request_id = p_request and approved_vials > 0) then
      perform app.err('NO_LINES', 'Approve at least one vial, or reject the request');
    end if;
    v_status := case when exists (select 1 from public.stock_request_lines where request_id = p_request and approved_vials < requested_vials)
                     then 'PARTIAL' else 'APPROVED' end;
  end if;

  update public.stock_requests
  set status = v_status, decided_by = v_me.id, decided_at = now(), note = coalesce(nullif(trim(p_note), ''), note)
  where id = p_request;
  perform app.audit('request.' || lower(v_status::text), 'stock_requests', rq.ref, null, null);
  return v_status;
end $$;

create or replace function public.rpc_request_approve_send(p_request bigint, p_lines jsonb, p_note text default null, p_extra jsonb default '[]'::jsonb)
returns text
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require('request.approve');
  rq public.stock_requests;
  v_ref text := app.new_ref('TR');
  v_txn bigint;
  ln record;
  it public.items;
  r record;
  v_need int;
  v_take int;
  v_moves jsonb := '[]'::jsonb;
  v_want jsonb := '[]'::jsonb;
  w record;
begin
  select * into rq from public.stock_requests where id = p_request for update;
  if rq.id is null or rq.to_location_id <> v_me.location_id then perform app.err('NOT_FOUND', 'request'); end if;
  if rq.status <> 'PENDING' then perform app.err('ALREADY_DECIDED'); end if;
  if not app.is_child(rq.from_location_id, v_me.location_id) then perform app.err('NOT_YOUR_CHILD', 'to'); end if;
  if length(coalesce(p_note, '')) > 500 then perform app.err('TOO_LONG', 'note'); end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb) || coalesce(p_extra, '[]'::jsonb)) x
    where (x ->> 'vials')::int < 0 or (x ->> 'vials')::int > app.max_qty()
  ) then
    perform app.err('INVALID_QUANTITY');
  end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_extra, '[]'::jsonb)) x
    where not exists (select 1 from public.items i where i.id = (x ->> 'item_id')::bigint and i.is_active)
  ) then
    perform app.err('INVALID_ITEM');
  end if;

  -- approved amounts: anything 0 or more; lines left out keep the asked amount
  update public.stock_request_lines rl
  set approved_vials = coalesce((
    select (x ->> 'vials')::int from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x where (x ->> 'item_id')::bigint = rl.item_id
  ), rl.requested_vials)
  where rl.request_id = p_request;

  -- what to send: the approved lines, then the extra lines (summed per item)
  for ln in
    select item_id, sum(vials)::int as vials from (
      select item_id, approved_vials as vials from public.stock_request_lines where request_id = p_request
      union all
      select (x ->> 'item_id')::bigint, coalesce((x ->> 'vials')::int, 0)
      from jsonb_array_elements(coalesce(p_extra, '[]'::jsonb)) x
    ) s
    group by item_id
    having sum(vials) > 0
    order by item_id
  loop
    v_want := v_want || jsonb_build_array(jsonb_build_object('item_id', ln.item_id, 'vials', ln.vials));
  end loop;
  if jsonb_array_length(v_want) = 0 then perform app.err('NO_LINES', 'Approve at least one vial, or reject the request'); end if;

  insert into public.stock_transactions (ref, type, status, tran_date, from_location_id, to_location_id, request_id, remark,
                                         dispatched_at, received_at, received_by, created_by)
  values (v_ref, 'TRANSFER', 'RECEIVED', app.today(), rq.to_location_id, rq.from_location_id, p_request,
          nullif(trim(p_note), ''), now(), now(), v_me.id, v_me.id)
  returning id into v_txn;

  for w in select (x ->> 'item_id')::bigint as item_id, (x ->> 'vials')::int as vials from jsonb_array_elements(v_want) x loop
    select * into it from public.items where id = w.item_id;
    if it.id is null then perform app.err('INVALID_ITEM'); end if;
    v_need := w.vials * it.pack_size;
    for r in
      select sb.batch_id, sb.qty
      from public.stock_balance sb join public.batches b on b.id = sb.batch_id
      where sb.location_id = rq.to_location_id and b.item_id = w.item_id and sb.qty > 0 and b.expiry >= app.today()
      order by b.expiry, b.id
    loop
      exit when v_need <= 0;
      -- whole vials only
      v_take := least(v_need, (r.qty / it.pack_size) * it.pack_size);
      continue when v_take <= 0;
      insert into public.stock_transaction_lines (transaction_id, batch_id, vials, quantity, received_quantity)
      values (v_txn, r.batch_id, v_take / it.pack_size, v_take, v_take);
      v_moves := v_moves || jsonb_build_array(
        jsonb_build_object('location_id', rq.to_location_id, 'batch_id', r.batch_id, 'qty', -v_take, 'movement', 'TRANSFER_OUT'),
        jsonb_build_object('location_id', rq.from_location_id, 'batch_id', r.batch_id, 'qty', v_take, 'movement', 'TRANSFER_IN'));
      v_need := v_need - v_take;
    end loop;
    if v_need > 0 then
      perform app.err('INSUFFICIENT_STOCK', json_build_object('location_id', rq.to_location_id, 'item_id', w.item_id, 'short', v_need)::text);
    end if;
  end loop;
  if jsonb_array_length(v_moves) = 0 then perform app.err('NO_LINES'); end if;

  -- stock_post locks balances and refuses to go below zero
  perform app.stock_post(v_txn, v_moves);
  update public.stock_requests
  set status = 'DISPATCHED', decided_by = v_me.id, decided_at = now(), note = coalesce(nullif(trim(p_note), ''), note)
  where id = p_request;
  perform app.audit('request.approve_send', 'stock_requests', rq.ref, null, jsonb_build_object('transfer', v_ref, 'extra', p_extra));
  return v_ref;
end $$;

/* ---------------- send / redistribute / monthly distribution ---------------- */
create or replace function public.rpc_dispatch(p_to bigint, p_lines jsonb, p_request bigint default null, p_from bigint default null, p_batch_ref uuid default null, p_remark text default null)
returns text
language plpgsql
security definer
set search_path to ''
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
  b public.batches;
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
    -- a redistribution never answers a request
    if p_request is not null then perform app.err('INVALID_REQUEST'); end if;
    v_ref := app.new_ref('RD');
    if not app.is_child(p_from, v_me.location_id) then perform app.err('NOT_YOUR_CHILD', 'from'); end if;
    if p_from = p_to then perform app.err('SAME_PLACE'); end if;
  end if;
  if p_to is null then perform app.err('DESTINATION_REQUIRED'); end if;
  if not app.is_child(p_to, v_me.location_id) then perform app.err('NOT_YOUR_CHILD', 'to'); end if;
  if length(coalesce(p_remark, '')) > 500 then perform app.err('TOO_LONG', 'remark'); end if;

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
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then perform app.err('NO_LINES'); end if;

  insert into public.stock_transactions (ref, type, status, tran_date, from_location_id, to_location_id, request_id, batch_ref, remark, dispatched_at, created_by)
  values (v_ref, v_type, 'DISPATCHED', app.today(), v_from, p_to, p_request, p_batch_ref, nullif(trim(p_remark), ''), now(), v_me.id)
  returning id into v_txn;

  for l in
    select (x ->> 'batch_id')::bigint as batch_id, (x ->> 'vials')::int as vials
    from jsonb_array_elements(p_lines) x
  loop
    if l.vials < 0 or l.vials > app.max_qty() then perform app.err('INVALID_QUANTITY'); end if;
    continue when coalesce(l.vials, 0) = 0;
    select * into b from public.batches where id = l.batch_id;
    if b.id is null then perform app.err('INVALID_BATCH'); end if;
    select * into it from public.items where id = b.item_id;
    -- an expired lot is wasted, never sent on
    if b.expiry < app.today() then
      perform app.err('LOT_EXPIRED_SEND', format('%s lot %s expired on %s', it.name, b.lot, b.expiry));
    end if;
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

/* ---------------- receive (region) ---------------- */
create or replace function public.rpc_receive(p_lines jsonb, p_source text default null, p_reference text default null)
returns text
language plpgsql
security definer
set search_path to ''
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
  if coalesce(trim(p_source), '') = '' then perform app.err('SOURCE_REQUIRED'); end if;
  if length(p_source) > 100 or length(coalesce(p_reference, '')) > 100 then perform app.err('TOO_LONG'); end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    perform app.err('NO_LINES');
  end if;

  insert into public.stock_transactions (ref, type, status, tran_date, to_location_id, source, reference_no, created_by)
  values (v_ref, 'RECEIVE', 'POSTED', app.today(), v_me.location_id, trim(p_source), nullif(trim(p_reference), ''), v_me.id)
  returning id into v_txn;

  for l in
    select (x ->> 'item_id')::bigint as item_id, upper(trim(x ->> 'lot')) as lot, (x ->> 'expiry')::date as expiry,
           (x ->> 'vials')::int as vials, coalesce((x ->> 'damaged')::boolean, false) as damaged
    from jsonb_array_elements(p_lines) x
  loop
    select * into it from public.items where id = l.item_id and is_active;
    if it.id is null then perform app.err('INVALID_ITEM'); end if;
    if coalesce(l.vials, 0) <= 0 or l.vials > app.max_qty() then perform app.err('INVALID_QUANTITY', it.name); end if;
    if coalesce(l.lot, '') = '' then perform app.err('LOT_REQUIRED', it.name); end if;
    if length(l.lot) > 40 then perform app.err('TOO_LONG', 'lot'); end if;
    if l.expiry is null then perform app.err('EXPIRY_REQUIRED', it.name); end if;
    -- stock that has already expired is not taken in
    if l.expiry <= app.today() then perform app.err('EXPIRY_PAST', format('%s lot %s', it.name, l.lot)); end if;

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

/* ---------------- month close / reopen ---------------- */
create or replace function public.rpc_period_close(p_period text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require('period.close');
begin
  if p_period is null or p_period !~ '^\d{4}-(0[1-9]|1[0-2])$' then perform app.err('INVALID_PERIOD'); end if;
  -- a month that has not started cannot be closed
  if p_period > app.period_of(app.today()) then perform app.err('INVALID_PERIOD', 'This month has not started'); end if;
  insert into public.periods (period) values (p_period) on conflict do nothing;
  if exists (select 1 from public.periods where period = p_period and status = 'CLOSED') then
    perform app.err('ALREADY_CLOSED');
  end if;
  update public.periods set status = 'CLOSED', closed_by = v_me.id, closed_at = now() where period = p_period and status = 'OPEN';
  perform app.audit('period.close', 'periods', p_period, null, null);
end $$;

create or replace function public.rpc_period_reopen(p_period text, p_reason text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require('period.close');
begin
  if length(trim(coalesce(p_reason, ''))) < 5 then perform app.err('REASON_REQUIRED'); end if;
  if length(p_reason) > 500 then perform app.err('TOO_LONG', 'reason'); end if;
  if not exists (select 1 from public.periods where period = p_period and status = 'CLOSED') then
    perform app.err('NOT_CLOSED');
  end if;
  update public.periods set status = 'OPEN', closed_by = null, closed_at = null where period = p_period;
  perform app.audit('period.reopen', 'periods', p_period, null, jsonb_build_object('reason', p_reason, 'by', v_me.id));
end $$;

/* ---------------- admin: places ---------------- */
create or replace function public.rpc_location_save(p_id bigint, p_name text, p_parent_id bigint, p_kind text, p_is_active boolean default true)
returns bigint
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.locations;
  v_id bigint;
  v_level public.location_level;
  v_ft public.facility_type;
  v_own public.ownership;
  v_parent public.locations;
begin
  if coalesce(trim(p_name), '') = '' then perform app.err('NAME_REQUIRED'); end if;
  if length(trim(p_name)) > 100 then perform app.err('TOO_LONG', 'name'); end if;
  if p_id is not null then
    select * into v_old from public.locations where id = p_id for update;
    if v_old.id is null then perform app.err('NOT_FOUND', 'location'); end if;
  end if;

  if v_old.level = 'REGION' then
    update public.locations set name = trim(p_name) where id = p_id;
    perform app.audit('location.update', 'locations', p_id::text, to_jsonb(v_old), jsonb_build_object('name', p_name));
    return p_id;
  end if;

  case p_kind
    when 'DCC' then v_level := 'DCC';
    when 'HF' then v_level := 'FACILITY'; v_ft := 'HF';
    when 'GOV' then v_level := 'FACILITY'; v_ft := 'HOSPITAL'; v_own := 'GOVERNMENT';
    when 'PRIVATE' then v_level := 'FACILITY'; v_ft := 'HOSPITAL'; v_own := 'PRIVATE';
    else perform app.err('INVALID_KIND');
  end case;

  -- every place but the region sits under an active parent, never under itself
  if p_parent_id is null then perform app.err('PARENT_REQUIRED'); end if;
  if p_parent_id = p_id then perform app.err('LOCATION_RULE', 'A place cannot sit under itself'); end if;
  select * into v_parent from public.locations where id = p_parent_id;
  if v_parent.id is null then perform app.err('NOT_FOUND', 'parent'); end if;
  if not v_parent.is_active and p_parent_id is distinct from v_old.parent_id then
    perform app.err('PARENT_INACTIVE');
  end if;

  if not coalesce(p_is_active, true) and p_id is not null
     and exists (select 1 from public.stock_balance where location_id = p_id and qty > 0) then
    perform app.err('HAS_STOCK', 'Move or record the remaining stock before closing this place');
  end if;
  if not coalesce(p_is_active, true) and p_id is not null
     and exists (select 1 from public.locations where parent_id = p_id and is_active) then
    perform app.err('HAS_CHILDREN', 'Close or move the places under it first');
  end if;

  begin
    if p_id is null then
      insert into public.locations (name, parent_id, level, facility_type, ownership, is_active)
      values (trim(p_name), p_parent_id, v_level, v_ft, v_own, coalesce(p_is_active, true))
      returning id into v_id;
      perform app.audit('location.create', 'locations', v_id::text, null, jsonb_build_object('name', p_name, 'kind', p_kind));
    else
      if v_old.level <> v_level and exists (select 1 from public.stock_ledger where location_id = p_id) then
        perform app.err('KIND_LOCKED', 'A place with stock history keeps its kind');
      end if;
      if v_old.level <> v_level and exists (select 1 from public.locations where parent_id = p_id) then
        perform app.err('KIND_LOCKED', 'A place with places under it keeps its kind');
      end if;
      update public.locations
      set name = trim(p_name), parent_id = p_parent_id, level = v_level,
          facility_type = v_ft, ownership = v_own, is_active = coalesce(p_is_active, true)
      where id = p_id;
      v_id := p_id;
      perform app.audit('location.update', 'locations', p_id::text, to_jsonb(v_old),
        jsonb_build_object('name', p_name, 'kind', p_kind, 'parent_id', p_parent_id, 'is_active', p_is_active));
    end if;
  exception
    when check_violation then perform app.err('LOCATION_RULE');
  end;
  return v_id;
end $$;

/* ---------------- admin: items and lots ---------------- */
create or replace function public.rpc_item_save(p_id bigint, p_name text, p_type item_type, p_parent_id bigint, p_base_unit base_unit, p_pack_unit pack_unit, p_pack_size integer, p_sort_order integer default 0, p_is_active boolean default true, p_rules jsonb default null)
returns bigint
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.items;
  v_id bigint;
  r record;
begin
  if coalesce(trim(p_name), '') = '' then perform app.err('NAME_REQUIRED'); end if;
  if length(trim(p_name)) > 100 then perform app.err('TOO_LONG', 'name'); end if;
  if p_type is null then perform app.err('TYPE_REQUIRED'); end if;
  if p_base_unit is null or p_pack_unit is null then perform app.err('UNIT_REQUIRED'); end if;
  if coalesce(p_pack_size, 0) < 1 or p_pack_size > 10000 then perform app.err('INVALID_PACK_SIZE'); end if;
  if p_type = 'DILUENT' and (p_parent_id is null or (select type from public.items where id = p_parent_id) is distinct from 'ANTIGEN') then
    perform app.err('DILUENT_NEEDS_ANTIGEN', 'A diluent belongs to an antigen');
  end if;
  if p_rules is not null and jsonb_typeof(p_rules) <> 'array' then perform app.err('INVALID_LINE'); end if;
  if p_type <> 'ANTIGEN' and jsonb_array_length(coalesce(p_rules, '[]'::jsonb)) > 0 then
    perform app.err('INVALID_ITEM', 'Only an antigen has supplies that go with it');
  end if;

  if p_id is not null then
    select * into v_old from public.items where id = p_id for update;
    if v_old.id is null then perform app.err('NOT_FOUND', 'item'); end if;
    -- changing the pack size would change what every recorded vial meant
    if v_old.pack_size <> p_pack_size and exists (
      select 1 from public.stock_ledger l join public.batches b on b.id = l.batch_id where b.item_id = p_id) then
      perform app.err('PACK_SIZE_LOCKED', 'This item has stock history; its pack size cannot change');
    end if;
    if v_old.type <> p_type and exists (select 1 from public.batches where item_id = p_id) then
      perform app.err('TYPE_LOCKED', 'This item has lots; its type cannot change');
    end if;
    if p_parent_id = p_id then perform app.err('DILUENT_NEEDS_ANTIGEN'); end if;
  end if;

  begin
    if p_id is null then
      insert into public.items (name, type, parent_id, base_unit, pack_unit, pack_size, sort_order, is_active)
      values (trim(p_name), p_type, case when p_type = 'DILUENT' then p_parent_id end,
              p_base_unit, p_pack_unit, p_pack_size, coalesce(p_sort_order, 0), coalesce(p_is_active, true))
      returning id into v_id;
      perform app.audit('item.create', 'items', v_id::text, null, jsonb_build_object('name', p_name, 'pack_size', p_pack_size));
    else
      update public.items
      set name = trim(p_name), type = p_type, parent_id = case when p_type = 'DILUENT' then p_parent_id end,
          base_unit = p_base_unit, pack_unit = p_pack_unit, pack_size = p_pack_size,
          sort_order = coalesce(p_sort_order, sort_order), is_active = coalesce(p_is_active, true)
      where id = p_id;
      v_id := p_id;
      perform app.audit('item.update', 'items', p_id::text, to_jsonb(v_old),
        jsonb_build_object('name', p_name, 'pack_size', p_pack_size, 'is_active', p_is_active));
    end if;
  exception
    when unique_violation then perform app.err('NAME_TAKEN', 'Another item has this name');
  end;

  -- an item that is no longer an antigen keeps no supplies
  if p_type <> 'ANTIGEN' then
    delete from public.item_accessory_rules where antigen_id = v_id;
  elsif p_rules is not null then
    delete from public.item_accessory_rules where antigen_id = v_id;
    for r in
      select (x ->> 'accessory_id')::bigint as accessory_id, (x ->> 'qty')::numeric as qty, x ->> 'per' as per
      from jsonb_array_elements(p_rules) x
    loop
      if (select type from public.items where id = r.accessory_id) is distinct from 'ACCESSORY' then
        perform app.err('INVALID_ITEM', 'A supply that goes with an antigen is a supply item');
      end if;
      if coalesce(r.qty, 0) <= 0 or r.qty > 999999 or r.per is null or r.per not in ('DOSE', 'VIAL') then perform app.err('INVALID_QUANTITY'); end if;
      begin
        insert into public.item_accessory_rules (antigen_id, accessory_id, qty, per)
        values (v_id, r.accessory_id, r.qty, r.per::public.rule_per);
      exception when unique_violation then perform app.err('INVALID_LINE', 'A supply is listed twice');
      end;
    end loop;
    perform app.audit('item.rules', 'item_accessory_rules', v_id::text, null, p_rules);
  end if;
  return v_id;
end $$;

create or replace function public.rpc_batch_update(p_id bigint, p_lot text, p_expiry date)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.batches;
begin
  select * into v_old from public.batches where id = p_id for update;
  if v_old.id is null then perform app.err('NOT_FOUND', 'lot'); end if;
  if coalesce(trim(p_lot), '') = '' then perform app.err('LOT_REQUIRED'); end if;
  if length(trim(p_lot)) > 40 then perform app.err('TOO_LONG', 'lot'); end if;
  if p_expiry is null then perform app.err('EXPIRY_REQUIRED'); end if;
  begin
    update public.batches set lot = upper(trim(p_lot)), expiry = p_expiry where id = p_id;
  exception when unique_violation then perform app.err('CODE_TAKEN', 'This item already has a lot with that number');
  end;
  perform app.audit('batch.update', 'batches', v_old.lot, to_jsonb(v_old), jsonb_build_object('lot', p_lot, 'expiry', p_expiry));
end $$;

/* ---------------- admin: people ---------------- */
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
  if p_id = v_me.id and (not coalesce(p_is_active, true) or p_role is distinct from 'ADMIN') then
    perform app.err('SELF_LOCKOUT', 'You cannot remove your own administrator access');
  end if;
  if coalesce(trim(p_full_name), '') = '' then perform app.err('NAME_REQUIRED'); end if;
  if length(trim(p_full_name)) > 100 then perform app.err('TOO_LONG', 'name'); end if;
  if nullif(trim(p_phone), '') is not null and trim(p_phone) !~ '^\+?[0-9 ()-]{6,20}$' then perform app.err('INVALID_PHONE'); end if;
  if p_role is null then perform app.err('INVALID_ROLE'); end if;
  select * into v_loc from public.locations where id = p_location_id;
  if v_loc.id is null then perform app.err('LOCATION_REQUIRED'); end if;
  if not v_loc.is_active and p_location_id is distinct from v_old.location_id then perform app.err('PARENT_INACTIVE'); end if;

  -- the profiles trigger raises ROLE_LOCATION_MISMATCH when role and place level disagree
  update public.profiles
  set full_name = trim(p_full_name), phone = nullif(trim(p_phone), ''), role = p_role, location_id = p_location_id,
      is_active = coalesce(p_is_active, true)
  where id = p_id;
  perform app.audit('user.update', 'profiles', v_old.email, to_jsonb(v_old),
    jsonb_build_object('role', p_role, 'location_id', p_location_id, 'is_active', p_is_active));
end $$;

/* ---------------- receive a delivery ---------------- */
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
      -- a shortfall always says why
      if v_reason is null then perform app.err('DIFF_REASON_REQUIRED'); end if;
      v_short := true;
      insert into public.transfer_discrepancies (line_id, reason) values (ln.id, v_reason);
    end if;
  end loop;

  perform app.stock_post(p_txn, v_moves);
  update public.stock_transactions
  set status = case when v_short then 'RECEIVED_WITH_DIFF' else 'RECEIVED' end::public.txn_status,
      received_by = v_me.id, received_at = now()
  where id = p_txn;
  return case when v_short then 'RECEIVED_WITH_DIFF' else 'RECEIVED' end::public.txn_status;
end $$;

/* ---------------- report remarks ---------------- */
create or replace function public.rpc_remark_save(p_location bigint, p_item bigint, p_period text, p_remark text)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me public.profiles := app.require('report.view');
begin
  if not app.in_scope(p_location) then perform app.err('FORBIDDEN'); end if;
  if p_period is null or p_period !~ '^\d{4}-(0[1-9]|1[0-2])$' then perform app.err('INVALID_PERIOD'); end if;
  if not exists (select 1 from public.items where id = p_item) then perform app.err('INVALID_ITEM'); end if;
  if length(coalesce(p_remark, '')) > 500 then perform app.err('TOO_LONG', 'remark'); end if;
  if exists (select 1 from public.periods where period = p_period and status = 'CLOSED') then
    perform app.err('PERIOD_CLOSED', p_period);
  end if;
  if coalesce(trim(p_remark), '') = '' then
    delete from public.report_remarks where location_id = p_location and item_id = p_item and period = p_period;
  else
    insert into public.report_remarks (location_id, item_id, period, remark)
    values (p_location, p_item, p_period, trim(p_remark))
    on conflict (location_id, item_id, period) do update set remark = excluded.remark;
  end if;
  perform app.audit('report.remark', 'report_remarks', p_location || '/' || p_item || '/' || p_period, null,
    jsonb_build_object('remark', nullif(trim(p_remark), ''), 'by', v_me.id));
end $$;
