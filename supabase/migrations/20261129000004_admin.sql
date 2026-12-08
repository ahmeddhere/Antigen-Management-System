-- Master data CRUD: administrators only (role ADMIN; a permission override cannot open these).
-- Delete is allowed only for records nothing points to; otherwise the answer is IN_USE and the
-- administrator deactivates instead. Stock history is never deleted.

create function app.require_admin() returns public.profiles
language plpgsql stable security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.me();
begin
  if v_me.id is null then perform app.err('UNAUTHENTICATED'); end if;
  if v_me.role <> 'ADMIN' then perform app.err('FORBIDDEN', 'Administrators only'); end if;
  return v_me;
end $$;

-- ---------- locations ----------
-- p_kind: DCC | HF | GOV (government hospital) | PRIVATE (private hospital). The region exists once and only its name changes.
create function public.rpc_location_save(
  p_id bigint, p_code text, p_name text, p_parent_id bigint, p_kind text, p_is_active boolean default true)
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
  v_code text := lower(trim(p_code));
begin
  if coalesce(trim(p_name), '') = '' then perform app.err('NAME_REQUIRED'); end if;
  if p_id is not null then
    select * into v_old from public.locations where id = p_id for update;
    if v_old.id is null then perform app.err('NOT_FOUND', 'location'); end if;
  end if;

  if v_old.level = 'REGION' then
    update public.locations set name = trim(p_name) where id = p_id;
    perform app.audit('location.update', 'locations', v_old.code, to_jsonb(v_old), jsonb_build_object('name', p_name));
    return p_id;
  end if;

  if v_code !~ '^[a-z0-9-]{2,40}$' then perform app.err('INVALID_CODE', 'Use 2 to 40 lowercase letters, numbers or dashes'); end if;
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
      insert into public.locations (code, name, parent_id, level, facility_type, ownership, is_active)
      values (v_code, trim(p_name), p_parent_id, v_level, v_ft, v_own, coalesce(p_is_active, true))
      returning id into v_id;
      perform app.audit('location.create', 'locations', v_code, null, jsonb_build_object('name', p_name, 'kind', p_kind));
    else
      if v_old.level <> v_level and exists (select 1 from public.stock_ledger where location_id = p_id) then
        perform app.err('KIND_LOCKED', 'A place with stock history keeps its kind');
      end if;
      update public.locations
      set code = v_code, name = trim(p_name), parent_id = p_parent_id, level = v_level,
          facility_type = v_ft, ownership = v_own, is_active = coalesce(p_is_active, true)
      where id = p_id;
      v_id := p_id;
      perform app.audit('location.update', 'locations', v_code, to_jsonb(v_old),
        jsonb_build_object('name', p_name, 'kind', p_kind, 'parent_id', p_parent_id, 'is_active', p_is_active));
    end if;
  exception
    when unique_violation then perform app.err('CODE_TAKEN');
    when check_violation then perform app.err('LOCATION_RULE');
  end;
  return v_id;
end $$;

create function public.rpc_location_delete(p_id bigint)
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
  perform app.audit('location.delete', 'locations', v_old.code, to_jsonb(v_old), null);
end $$;

-- ---------- items ----------
create function public.rpc_item_save(
  p_id bigint, p_code text, p_name text, p_type public.item_type, p_parent_id bigint,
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
  v_code text := lower(trim(p_code));
begin
  if coalesce(trim(p_name), '') = '' then perform app.err('NAME_REQUIRED'); end if;
  if v_code !~ '^[a-z0-9-]{2,40}$' then perform app.err('INVALID_CODE', 'Use 2 to 40 lowercase letters, numbers or dashes'); end if;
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
      insert into public.items (code, name, type, parent_id, base_unit, pack_unit, pack_size, sort_order, is_active)
      values (v_code, trim(p_name), p_type, case when p_type = 'DILUENT' then p_parent_id end,
              p_base_unit, p_pack_unit, p_pack_size, coalesce(p_sort_order, 0), coalesce(p_is_active, true))
      returning id into v_id;
      perform app.audit('item.create', 'items', v_code, null, jsonb_build_object('name', p_name, 'pack_size', p_pack_size));
    else
      update public.items
      set code = v_code, name = trim(p_name), type = p_type, parent_id = case when p_type = 'DILUENT' then p_parent_id end,
          base_unit = p_base_unit, pack_unit = p_pack_unit, pack_size = p_pack_size,
          sort_order = coalesce(p_sort_order, sort_order), is_active = coalesce(p_is_active, true)
      where id = p_id;
      v_id := p_id;
      perform app.audit('item.update', 'items', v_code, to_jsonb(v_old),
        jsonb_build_object('name', p_name, 'pack_size', p_pack_size, 'is_active', p_is_active));
    end if;
  exception
    when unique_violation then perform app.err('CODE_TAKEN', 'Another item has this code or name');
  end;
  return v_id;
end $$;

create function public.rpc_item_delete(p_id bigint)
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
  perform app.audit('item.delete', 'items', v_old.code, to_jsonb(v_old), null);
end $$;

-- ---------- accessory rules (qty in the accessory base unit) ----------
create function public.rpc_rule_save(p_antigen_id bigint, p_accessory_id bigint, p_qty numeric, p_per public.rule_per)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require_admin();
begin
  if (select type from public.items where id = p_antigen_id) is distinct from 'ANTIGEN' then perform app.err('INVALID_ITEM', 'Rules start from an antigen'); end if;
  if (select type from public.items where id = p_accessory_id) not in ('DILUENT', 'ACCESSORY') then perform app.err('INVALID_ITEM', 'Rules take a diluent or a supply'); end if;
  if coalesce(p_qty, 0) <= 0 then perform app.err('INVALID_QUANTITY'); end if;
  insert into public.item_accessory_rules (antigen_id, accessory_id, qty, per)
  values (p_antigen_id, p_accessory_id, p_qty, p_per)
  on conflict (antigen_id, accessory_id) do update set qty = excluded.qty, per = excluded.per;
  perform app.audit('rule.save', 'item_accessory_rules', p_antigen_id || '>' || p_accessory_id, null,
    jsonb_build_object('qty', p_qty, 'per', p_per));
end $$;

create function public.rpc_rule_delete(p_antigen_id bigint, p_accessory_id bigint)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require_admin();
begin
  delete from public.item_accessory_rules where antigen_id = p_antigen_id and accessory_id = p_accessory_id;
  perform app.audit('rule.delete', 'item_accessory_rules', p_antigen_id || '>' || p_accessory_id, null, null);
end $$;

-- ---------- lots: fix a typo in lot or expiry; delete only an unused lot ----------
create function public.rpc_batch_update(p_id bigint, p_lot text, p_expiry date)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.batches;
begin
  select * into v_old from public.batches where id = p_id for update;
  if v_old.id is null then perform app.err('NOT_FOUND', 'lot'); end if;
  if coalesce(trim(p_lot), '') = '' or p_expiry is null then perform app.err('INVALID_LINE'); end if;
  begin
    update public.batches set lot = upper(trim(p_lot)), expiry = p_expiry where id = p_id;
  exception when unique_violation then perform app.err('CODE_TAKEN', 'This item already has a lot with that number');
  end;
  perform app.audit('batch.update', 'batches', v_old.lot, to_jsonb(v_old), jsonb_build_object('lot', p_lot, 'expiry', p_expiry));
end $$;

create function public.rpc_batch_delete(p_id bigint)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.batches;
begin
  select * into v_old from public.batches where id = p_id for update;
  if v_old.id is null then perform app.err('NOT_FOUND', 'lot'); end if;
  if exists (select 1 from public.stock_ledger where batch_id = p_id)
     or exists (select 1 from public.stock_transaction_lines where batch_id = p_id) then
    perform app.err('IN_USE', 'This lot has stock history');
  end if;
  delete from public.stock_balance where batch_id = p_id;
  delete from public.batches where id = p_id;
  perform app.audit('batch.delete', 'batches', v_old.lot, to_jsonb(v_old), null);
end $$;

-- ---------- people (account email, password and delete go through the server route with the service key) ----------
create function public.rpc_profile_update(
  p_id uuid, p_full_name text, p_phone text, p_role public.user_role, p_location_id bigint,
  p_overrides jsonb default '{}'::jsonb, p_is_active boolean default true)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require_admin();
  v_old public.profiles;
begin
  select * into v_old from public.profiles where id = p_id for update;
  if v_old.id is null then perform app.err('NOT_FOUND', 'user'); end if;
  if p_id = v_me.id and (not coalesce(p_is_active, true) or p_role <> 'ADMIN') then
    perform app.err('SELF_LOCKOUT', 'You cannot remove your own administrator access');
  end if;
  if coalesce(trim(p_full_name), '') = '' then perform app.err('NAME_REQUIRED'); end if;
  if jsonb_typeof(coalesce(p_overrides, '{}'::jsonb)) <> 'object' then perform app.err('INVALID_OVERRIDES'); end if;

  -- the profiles trigger raises ROLE_LOCATION_MISMATCH when role and place level disagree
  update public.profiles
  set full_name = trim(p_full_name), phone = nullif(trim(p_phone), ''), role = p_role, location_id = p_location_id,
      permission_overrides = coalesce(p_overrides, '{}'::jsonb), is_active = coalesce(p_is_active, true)
  where id = p_id;
  perform app.audit('user.update', 'profiles', v_old.email, to_jsonb(v_old),
    jsonb_build_object('role', p_role, 'location_id', p_location_id, 'overrides', p_overrides, 'is_active', p_is_active));
end $$;

-- ---------- grants ----------
revoke all on function app.require_admin() from public;
revoke execute on function
  public.rpc_location_save(bigint, text, text, bigint, text, boolean),
  public.rpc_location_delete(bigint),
  public.rpc_item_save(bigint, text, text, public.item_type, bigint, public.base_unit, public.pack_unit, int, int, boolean),
  public.rpc_item_delete(bigint),
  public.rpc_rule_save(bigint, bigint, numeric, public.rule_per),
  public.rpc_rule_delete(bigint, bigint),
  public.rpc_batch_update(bigint, text, date),
  public.rpc_batch_delete(bigint),
  public.rpc_profile_update(uuid, text, text, public.user_role, bigint, jsonb, boolean)
from public, anon;
grant execute on function
  public.rpc_location_save(bigint, text, text, bigint, text, boolean),
  public.rpc_location_delete(bigint),
  public.rpc_item_save(bigint, text, text, public.item_type, bigint, public.base_unit, public.pack_unit, int, int, boolean),
  public.rpc_item_delete(bigint),
  public.rpc_rule_save(bigint, bigint, numeric, public.rule_per),
  public.rpc_rule_delete(bigint, bigint),
  public.rpc_batch_update(bigint, text, date),
  public.rpc_batch_delete(bigint),
  public.rpc_profile_update(uuid, text, text, public.user_role, bigint, jsonb, boolean)
to authenticated;
