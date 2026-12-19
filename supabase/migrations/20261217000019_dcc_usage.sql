-- A DCC records usage too:
--   * for its own store, every day, the same way a facility does (and corrects it once, in the window);
--   * for a facility under it, today as well as an earlier day (today's entry is not marked late).

-- ---------- DCC gets usage.create and usage.edit (lib/session.tsx mirrors this) ----------
create or replace function app.role_perms(p_role public.user_role) returns text[]
language sql immutable
as $$
  select case p_role
    when 'ADMIN' then array[
      'receive.create', 'transfer.create', 'transfer.redistribute', 'distribution.create', 'request.create', 'request.approve',
      'request.edit', 'usage.create', 'usage.edit', 'usage.late_entry', 'wastage.create', 'transaction.cancel',
      'transaction.edit', 'transaction.delete', 'discrepancy.resolve', 'stock.view', 'report.view', 'report.export',
      'period.close', 'users.manage', 'settings.manage']
    when 'REGION' then array[
      'receive.create', 'transfer.create', 'transfer.redistribute', 'distribution.create', 'request.create', 'request.approve',
      'request.edit', 'usage.create', 'usage.edit', 'usage.late_entry', 'wastage.create', 'transaction.cancel',
      'transaction.edit', 'transaction.delete', 'discrepancy.resolve', 'stock.view', 'report.view', 'report.export',
      'period.close', 'users.manage', 'settings.manage']
    when 'DCC' then array[
      'transfer.create', 'transfer.redistribute', 'request.create', 'request.approve', 'usage.create', 'usage.edit',
      'usage.late_entry', 'wastage.create', 'discrepancy.resolve', 'stock.view', 'report.view', 'report.export']
    when 'FACILITY' then array[
      'request.create', 'usage.create', 'usage.edit', 'wastage.create', 'stock.view', 'report.view']
  end
$$;

-- ---------- usage: own store (facility or DCC), or a place under me for today or an earlier day ----------
create or replace function public.rpc_usage_save(p_lines jsonb, p_facility bigint default null, p_date date default null)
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
    if (select level from public.locations where id = v_facility) not in ('FACILITY', 'DCC') then
      perform app.err('FORBIDDEN', 'Usage is entered for a facility or a DCC');
    end if;
  else
    perform app.require('usage.late_entry');
    if not (app.is_child(p_facility, v_me.location_id) or app.is_manager()) then perform app.err('NOT_YOUR_CHILD'); end if;
    if p_date is not null and p_date > app.today() then perform app.err('INVALID_DATE', 'Usage cannot be entered for a future day'); end if;
    v_facility := p_facility;
    v_date := coalesce(p_date, app.today());
    v_late := v_date < app.today();
    if (select level from public.locations where id = v_facility) <> 'FACILITY' then
      perform app.err('FORBIDDEN', 'Usage is entered for a facility');
    end if;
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
