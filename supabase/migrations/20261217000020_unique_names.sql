-- Place and item names are shown on their own everywhere (pickers, transfers, reports), so two with the
-- same name cannot be told apart. Names are now unique, ignoring case and outer spaces.
-- rpc_item_save already turns the unique violation into NAME_TAKEN; for places the app maps the
-- locations_name_key violation to PLACE_NAME_TAKEN (lib/errors.ts).

-- stop with a clear message if existing data already has duplicates: rename them first
do $$
declare
  v text;
begin
  select string_agg(n, ', ') into v
  from (select lower(btrim(name)) as n from public.locations group by 1 having count(*) > 1) d;
  if v is not null then
    raise exception 'Places with the same name: %. Rename them, then run this migration again.', v;
  end if;

  select string_agg(n, ', ') into v
  from (select lower(btrim(name)) as n from public.items group by 1 having count(*) > 1) d;
  if v is not null then
    raise exception 'Items with the same name: %. Rename them, then run this migration again.', v;
  end if;
end $$;

create unique index locations_name_key on public.locations (lower(btrim(name)));
create unique index items_name_ci_key on public.items (lower(btrim(name)));
