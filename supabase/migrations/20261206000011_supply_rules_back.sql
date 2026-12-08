-- Supply rules are back (after 20261129000007 dropped them).
-- An antigen lists the supplies that go with it: accessory item, quantity (in the supply's base unit)
-- and per DOSE or per VIAL. The screens use the rules only to fill in lines (Send, Distribute,
-- Approve & send, Usage); every filled line is shown and can be changed before saving.
-- The database never takes supplies on its own: it records exactly the lines it receives.

do $$ begin
  create type public.rule_per as enum ('DOSE', 'VIAL');
exception when duplicate_object then null;
end $$;

create table if not exists public.item_accessory_rules (
  antigen_id bigint not null references public.items (id),
  accessory_id bigint not null references public.items (id),
  qty numeric(8, 2) not null check (qty > 0),
  per public.rule_per not null,
  primary key (antigen_id, accessory_id),
  check (antigen_id <> accessory_id)
);

alter table public.item_accessory_rules enable row level security;
drop policy if exists read_rules on public.item_accessory_rules;
create policy read_rules on public.item_accessory_rules for select to authenticated using (true);
revoke all on public.item_accessory_rules from anon;
revoke all on public.item_accessory_rules from authenticated;
grant select on public.item_accessory_rules to authenticated;

-- the old one-rule RPCs (still present where 20261129000007 has not run): rules are saved with the antigen now
drop function if exists public.rpc_rule_save(bigint, bigint, numeric, public.rule_per);
drop function if exists public.rpc_rule_delete(bigint, bigint);

-- ---------- item save: the antigen's supplies are saved with it ----------
-- p_rules: [{accessory_id, qty, per}] replaces the antigen's rules; null leaves them as they are.
drop function if exists public.rpc_item_save(bigint, text, public.item_type, bigint, public.base_unit, public.pack_unit, int, int, boolean);

create function public.rpc_item_save(
  p_id bigint, p_name text, p_type public.item_type, p_parent_id bigint,
  p_base_unit public.base_unit, p_pack_unit public.pack_unit, p_pack_size int,
  p_sort_order int default 0, p_is_active boolean default true, p_rules jsonb default null)
returns bigint
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.items;
  v_id bigint;
  r record;
begin
  if coalesce(trim(p_name), '') = '' then perform app.err('NAME_REQUIRED'); end if;
  if coalesce(p_pack_size, 0) < 1 then perform app.err('INVALID_PACK_SIZE'); end if;
  if p_type = 'DILUENT' and (p_parent_id is null or (select type from public.items where id = p_parent_id) <> 'ANTIGEN') then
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
      if coalesce(r.qty, 0) <= 0 or r.per is null or r.per not in ('DOSE', 'VIAL') then perform app.err('INVALID_QUANTITY'); end if;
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

-- ---------- item delete: its rules go with it (rules are settings, not history) ----------
create or replace function public.rpc_item_delete(p_id bigint)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.items;
begin
  select * into v_old from public.items where id = p_id for update;
  if v_old.id is null then perform app.err('NOT_FOUND', 'item'); end if;
  if exists (select 1 from public.batches where item_id = p_id)
     or exists (select 1 from public.items where parent_id = p_id)
     or exists (select 1 from public.stock_request_lines where item_id = p_id)
     or exists (select 1 from public.usage_lines where item_id = p_id) then
    perform app.err('IN_USE', 'This item has lots or history. Deactivate it instead.');
  end if;
  delete from public.item_accessory_rules where antigen_id = p_id or accessory_id = p_id;
  delete from public.items where id = p_id;
  perform app.audit('item.delete', 'items', p_id::text, to_jsonb(v_old), null);
end $$;

-- ---------- approve and send: the diluent and supplies come from the screen ----------
-- p_lines: [{item_id, vials}] approved amounts of the requested items (lines left out keep the asked amount)
-- p_extra: [{item_id, vials}] items sent with them (the vaccine's diluent and supplies), as shown and changed
--          on the screen. Not enough stock of any line is an error, as on every other transfer.
drop function if exists public.rpc_request_approve_send(bigint, jsonb, text);

create function public.rpc_request_approve_send(p_request bigint, p_lines jsonb, p_note text default null, p_extra jsonb default '[]'::jsonb)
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

  -- what to send: the approved lines, then the extra lines (summed per item)
  for ln in
    select item_id, sum(vials)::int as vials from (
      select item_id, approved_vials as vials from public.stock_request_lines where request_id = p_request
      union all
      select (x ->> 'item_id')::bigint, greatest(0, coalesce((x ->> 'vials')::int, 0))
      from jsonb_array_elements(coalesce(p_extra, '[]'::jsonb)) x
    ) s
    group by item_id
    having sum(vials) > 0
    order by item_id
  loop
    v_want := v_want || jsonb_build_array(jsonb_build_object('item_id', ln.item_id, 'vials', ln.vials));
  end loop;
  if jsonb_array_length(v_want) = 0 then perform app.err('NO_LINES'); end if;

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

revoke execute on function
  public.rpc_item_save(bigint, text, public.item_type, bigint, public.base_unit, public.pack_unit, int, int, boolean, jsonb),
  public.rpc_request_approve_send(bigint, jsonb, text, jsonb)
from public, anon;
grant execute on function
  public.rpc_item_save(bigint, text, public.item_type, bigint, public.base_unit, public.pack_unit, int, int, boolean, jsonb),
  public.rpc_request_approve_send(bigint, jsonb, text, jsonb)
to authenticated;
