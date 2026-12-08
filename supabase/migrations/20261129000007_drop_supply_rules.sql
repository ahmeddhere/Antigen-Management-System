-- Drop supply rules: an item no longer pulls its syringes or diluent automatically.
-- Diluents and supplies are entered by hand on the usage form, the same way as antigens.

drop function if exists public.rpc_rule_save(bigint, bigint, numeric, public.rule_per);
drop function if exists public.rpc_rule_delete(bigint, bigint);

-- post the usage lines of a USAGE transaction: every item is entered by hand, not enough stock is an error
create or replace function app.post_usage(p_txn bigint, p_location bigint, p_lines jsonb) returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  l record;
  it public.items;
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
    if it.id is null then
      perform app.err('INVALID_ITEM', 'Unknown item');
    end if;
    if least(l.good, l.open_vial, l.vvm, l.expired, l.broken) < 0 then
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
  delete from public.items where id = p_id;
  perform app.audit('item.delete', 'items', p_id::text, to_jsonb(v_old), null);
end $$;

drop table if exists public.item_accessory_rules;
drop type if exists public.rule_per;
