-- A delivery is accepted in full: the receiver can no longer enter a smaller quantity or report a
-- shortfall. Every line is received exactly as sent and the transfer becomes RECEIVED.
-- Same signature as before (create or replace), so the grants from 20261129000003_security.sql stay.
-- p_lines is still read so an old screen that sends a different quantity is refused, not silently
-- taken in full. Earlier transfer_discrepancies rows are kept in the database.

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
  if t.to_location_id <> v_me.location_id and v_me.role <> 'ADMIN' then perform app.err('FORBIDDEN', 'Only the receiver confirms'); end if;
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
