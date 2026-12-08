-- Approve a request and send it in one step.
-- The approver may change the amount (more or less than asked). Stock leaves the approver's store
-- (first-expiry lot first, expired lots never sent) and lands in the requester's store at once:
-- no separate dispatch or receive step. A vaccine's diluent goes with it in the same vials when the
-- request did not list it and the store has some.
-- p_lines: [{item_id, vials}]

-- the approver may give more than was asked
alter table public.stock_request_lines drop constraint if exists stock_request_lines_check;

create function public.rpc_request_approve_send(p_request bigint, p_lines jsonb, p_note text default null)
returns text
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('request.approve');
  rq public.stock_requests;
  v_ref text := app.new_ref('TR');
  v_txn bigint;
  ln record;
  it public.items;
  dil public.items;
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

  -- approved amounts: anything 0 or more; lines left out keep the asked amount
  update public.stock_request_lines rl
  set approved_vials = greatest(0, coalesce((
    select (x ->> 'vials')::int from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x where (x ->> 'item_id')::bigint = rl.item_id
  ), rl.requested_vials))
  where rl.request_id = p_request;

  -- what to send: approved lines (strict), plus each vaccine's diluent if not asked for (soft)
  for ln in select item_id, approved_vials from public.stock_request_lines where request_id = p_request and approved_vials > 0 order by item_id loop
    v_want := v_want || jsonb_build_array(jsonb_build_object('item_id', ln.item_id, 'vials', ln.approved_vials, 'strict', true));
    dil := null;
    select * into dil from public.items where type = 'DILUENT' and parent_id = ln.item_id and is_active limit 1;
    if dil.id is not null and not exists (select 1 from public.stock_request_lines where request_id = p_request and item_id = dil.id) then
      v_want := v_want || jsonb_build_array(jsonb_build_object('item_id', dil.id, 'vials', ln.approved_vials, 'strict', false));
    end if;
  end loop;
  if jsonb_array_length(v_want) = 0 then perform app.err('NO_LINES'); end if;

  insert into public.stock_transactions (ref, type, status, tran_date, from_location_id, to_location_id, request_id, remark,
                                         dispatched_at, received_at, received_by, created_by)
  values (v_ref, 'TRANSFER', 'RECEIVED', app.today(), rq.to_location_id, rq.from_location_id, p_request,
          nullif(trim(p_note), ''), now(), now(), v_me.id, v_me.id)
  returning id into v_txn;

  for w in select (x ->> 'item_id')::bigint as item_id, (x ->> 'vials')::int as vials, (x ->> 'strict')::boolean as must
           from jsonb_array_elements(v_want) x loop
    select * into it from public.items where id = w.item_id;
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
    if v_need > 0 and w.must then
      perform app.err('INSUFFICIENT_STOCK', json_build_object('location_id', rq.to_location_id, 'item_id', w.item_id, 'short', v_need)::text);
    end if;
  end loop;
  if jsonb_array_length(v_moves) = 0 then perform app.err('NO_LINES'); end if;

  -- stock_post locks balances and refuses to go below zero
  perform app.stock_post(v_txn, v_moves);
  update public.stock_requests
  set status = 'DISPATCHED', decided_by = v_me.id, decided_at = now(), note = coalesce(nullif(trim(p_note), ''), note)
  where id = p_request;
  perform app.audit('request.approve_send', 'stock_requests', rq.ref, null, jsonb_build_object('transfer', v_ref));
  return v_ref;
end $$;

revoke execute on function public.rpc_request_approve_send(bigint, jsonb, text) from public, anon;
grant execute on function public.rpc_request_approve_send(bigint, jsonb, text) to authenticated;
