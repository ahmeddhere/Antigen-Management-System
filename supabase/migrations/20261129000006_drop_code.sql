-- Drop the text `code` column from locations and items: the numeric id is the only identifier.
-- The admin save RPCs lose their p_code argument; v_stock loses location_code / item_code.

drop view if exists public.v_stock;

drop function if exists public.rpc_location_save(bigint, text, text, bigint, text, boolean);
drop function if exists public.rpc_item_save(bigint, text, text, public.item_type, bigint, public.base_unit, public.pack_unit, int, int, boolean);

-- delete RPCs logged v_old.code in the audit trail: recreate them to log the id
create or replace function public.rpc_location_delete(p_id bigint)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.locations;
begin
  select * into v_old from public.locations where id = p_id for update;
  if v_old.id is null then perform app.err('NOT_FOUND', 'location'); end if;
  if v_old.level = 'REGION'
     or exists (select 1 from public.locations where parent_id = p_id)
     or exists (select 1 from public.profiles where location_id = p_id)
     or exists (select 1 from public.stock_ledger where location_id = p_id)
     or exists (select 1 from public.stock_requests where from_location_id = p_id or to_location_id = p_id)
     or exists (select 1 from public.stock_transactions where from_location_id = p_id or to_location_id = p_id) then
    perform app.err('IN_USE', 'This place has history, people or places under it. Deactivate it instead.');
  end if;
  delete from public.stock_balance where location_id = p_id and qty = 0;
  delete from public.report_remarks where location_id = p_id;
  delete from public.locations where id = p_id;
  perform app.audit('location.delete', 'locations', p_id::text, to_jsonb(v_old), null);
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
  delete from public.item_accessory_rules where antigen_id = p_id or accessory_id = p_id;
  delete from public.items where id = p_id;
  perform app.audit('item.delete', 'items', p_id::text, to_jsonb(v_old), null);
end $$;

alter table public.locations drop column code;
alter table public.items drop column code;

-- ---------- locations ----------
-- p_kind: DCC | HF | GOV (government hospital) | PRIVATE (private hospital). The region exists once and only its name changes.
create function public.rpc_location_save(
  p_id bigint, p_name text, p_parent_id bigint, p_kind text, p_is_active boolean default true)
returns bigint
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.locations;
  v_id bigint;
  v_level public.location_level;
  v_ft public.facility_type;
  v_own public.ownership;
begin
  if coalesce(trim(p_name), '') = '' then perform app.err('NAME_REQUIRED'); end if;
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

  if not coalesce(p_is_active, true) and p_id is not null
     and exists (select 1 from public.stock_balance where location_id = p_id and qty > 0) then
    perform app.err('HAS_STOCK', 'Move or record the remaining stock before closing this place');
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

-- ---------- items ----------
create function public.rpc_item_save(
  p_id bigint, p_name text, p_type public.item_type, p_parent_id bigint,
  p_base_unit public.base_unit, p_pack_unit public.pack_unit, p_pack_size int,
  p_sort_order int default 0, p_is_active boolean default true)
returns bigint
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.items;
  v_id bigint;
begin
  if coalesce(trim(p_name), '') = '' then perform app.err('NAME_REQUIRED'); end if;
  if coalesce(p_pack_size, 0) < 1 then perform app.err('INVALID_PACK_SIZE'); end if;
  if p_type = 'DILUENT' and (p_parent_id is null or (select type from public.items where id = p_parent_id) <> 'ANTIGEN') then
    perform app.err('DILUENT_NEEDS_ANTIGEN', 'A diluent belongs to an antigen');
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
  return v_id;
end $$;

-- ---------- read view without codes ----------
create view public.v_stock with (security_invoker = true) as
select sb.location_id, l.name as location_name,
       b.item_id, i.name as item_name, i.type as item_type,
       sb.batch_id, b.lot, b.expiry, sb.qty as doses,
       round(sb.qty::numeric / i.pack_size, 1) as packs, i.pack_size, i.base_unit, i.pack_unit
from public.stock_balance sb
join public.locations l on l.id = sb.location_id
join public.batches b on b.id = sb.batch_id
join public.items i on i.id = b.item_id
where sb.qty > 0;
grant select on public.v_stock to authenticated;

revoke execute on function
  public.rpc_location_save(bigint, text, bigint, text, boolean),
  public.rpc_item_save(bigint, text, public.item_type, bigint, public.base_unit, public.pack_unit, int, int, boolean)
from public, anon;
grant execute on function
  public.rpc_location_save(bigint, text, bigint, text, boolean),
  public.rpc_item_save(bigint, text, public.item_type, bigint, public.base_unit, public.pack_unit, int, int, boolean)
to authenticated;
