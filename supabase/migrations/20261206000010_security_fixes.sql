-- Security audit fixes (2026-12-06).
-- 1. rpc_dispatch: a redistribution must not carry a request id. Before, p_request was only checked
--    for a transfer; with p_from set, any request id (even one outside the caller's places) was linked
--    to the redistribution and its status set to DISPATCHED.
-- 2. v_stock: the view was re-created after the grants migration, so it picked up Supabase's default
--    grants (anon: all; authenticated: write). Reads stay for signed-in users only.

create or replace function public.rpc_dispatch(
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
    -- a redistribution never answers a request
    if p_request is not null then perform app.err('INVALID_REQUEST'); end if;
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

-- create or replace keeps the existing grants; restate them so this file stands on its own
revoke execute on function public.rpc_dispatch(bigint, jsonb, bigint, bigint, uuid, text) from public, anon;
grant execute on function public.rpc_dispatch(bigint, jsonb, bigint, bigint, uuid, text) to authenticated;

revoke all on public.v_stock from anon;
revoke all on public.v_stock from authenticated;
grant select on public.v_stock to authenticated;
