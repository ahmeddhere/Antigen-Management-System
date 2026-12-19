-- No more "accept" step: sending a transfer or redistribution moves the stock into the destination
-- store at once. rpc_dispatch now posts the OUT and the IN in one go and stores the transfer as
-- RECEIVED (like rpc_request_approve_send already did). Deliveries still in transit are received now.
-- rpc_confirm stays only so old clients get ALREADY_CONFIRMED instead of a missing function.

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
  v_in public.movement;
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
    v_in := 'TRANSFER_IN';
    v_ref := app.new_ref('TR');
  else
    v_me := app.require('transfer.redistribute');
    v_from := p_from;
    v_type := 'REDISTRIBUTION';
    v_out := 'REDIST_OUT';
    v_in := 'REDIST_IN';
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

  insert into public.stock_transactions (ref, type, status, tran_date, from_location_id, to_location_id, request_id, batch_ref, remark,
                                         dispatched_at, received_at, received_by, created_by)
  values (v_ref, v_type, 'RECEIVED', app.today(), v_from, p_to, p_request, p_batch_ref, nullif(trim(p_remark), ''),
          now(), now(), v_me.id, v_me.id)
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
    insert into public.stock_transaction_lines (transaction_id, batch_id, vials, quantity, received_quantity)
    values (v_txn, l.batch_id, l.vials, v_qty, v_qty);
    v_moves := v_moves || jsonb_build_array(
      jsonb_build_object('location_id', v_from, 'batch_id', l.batch_id, 'qty', -v_qty, 'movement', v_out),
      jsonb_build_object('location_id', p_to, 'batch_id', l.batch_id, 'qty', v_qty, 'movement', v_in));
  end loop;
  if jsonb_array_length(v_moves) = 0 then perform app.err('NO_LINES'); end if;

  -- stock_post locks balances and refuses to go below zero
  perform app.stock_post(v_txn, v_moves);
  if p_request is not null then
    update public.stock_requests set status = 'DISPATCHED' where id = p_request;
  end if;
  return v_ref;
end $$;

-- a transfer can no longer be put back "in transit" by an edit: it is always received
create or replace function public.rpc_transfer_edit(p_txn bigint, p_lines jsonb, p_to bigint default null, p_received boolean default null, p_remark text default null)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('transaction.edit');
  t public.stock_transactions;
  v_to bigint;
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
    jsonb_build_object('to', v_to, 'lines', p_lines));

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
    values (p_txn, l.batch_id, l.vials, v_qty, v_qty);
    v_moves := v_moves || jsonb_build_array(
      jsonb_build_object('location_id', t.from_location_id, 'batch_id', l.batch_id, 'qty', -v_qty, 'movement', v_out),
      jsonb_build_object('location_id', v_to, 'batch_id', l.batch_id, 'qty', v_qty, 'movement', v_in));
  end loop;
  if jsonb_array_length(v_moves) = 0 then perform app.err('NO_LINES'); end if;

  perform app.stock_repost(p_txn, v_moves);
  update public.stock_transactions
  set to_location_id = v_to,
      remark = coalesce(nullif(trim(p_remark), ''), remark),
      status = 'RECEIVED'::public.txn_status,
      received_by = coalesce(received_by, v_me.id),
      received_at = coalesce(received_at, now())
  where id = p_txn;
end $$;

-- receive every delivery still in transit. Written straight to the ledger (not app.stock_post) so a
-- transfer dated in a closed month is received too; the IN is dated like its OUT.
do $$
declare
  t record;
begin
  for t in
    select id, type, to_location_id, tran_date, created_by
    from public.stock_transactions
    where status = 'DISPATCHED' and type in ('TRANSFER', 'REDISTRIBUTION')
    order by id
  loop
    update public.stock_transaction_lines set received_quantity = quantity where transaction_id = t.id;

    insert into public.stock_balance (location_id, batch_id, qty)
    select t.to_location_id, batch_id, 0 from public.stock_transaction_lines where transaction_id = t.id and quantity > 0
    on conflict do nothing;

    update public.stock_balance sb
    set qty = sb.qty + s.q
    from (
      select batch_id, sum(quantity)::int as q from public.stock_transaction_lines
      where transaction_id = t.id and quantity > 0 group by batch_id
    ) s
    where sb.location_id = t.to_location_id and sb.batch_id = s.batch_id;

    insert into public.stock_ledger (transaction_id, location_id, batch_id, qty, movement, tran_date)
    select t.id, t.to_location_id, batch_id, sum(quantity)::int,
           (case when t.type = 'TRANSFER' then 'TRANSFER_IN' else 'REDIST_IN' end)::public.movement, t.tran_date
    from public.stock_transaction_lines
    where transaction_id = t.id and quantity > 0
    group by batch_id;

    update public.stock_transactions
    set status = 'RECEIVED', received_at = now(), received_by = t.created_by
    where id = t.id;
  end loop;
end $$;
