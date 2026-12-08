-- Banadir EPI stock — core schema (database design v2, docs/DATABASE.md)
-- Every quantity is in the item's base unit (doses or pcs). Vials only appear as user input.

create schema if not exists app;

-- ---------- enums ----------
create type public.location_level as enum ('REGION', 'DCC', 'FACILITY');
create type public.facility_type as enum ('HF', 'HOSPITAL');
create type public.ownership as enum ('GOVERNMENT', 'PRIVATE');
create type public.user_role as enum ('ADMIN', 'REGION', 'DCC', 'FACILITY');
create type public.item_type as enum ('ANTIGEN', 'DILUENT', 'ACCESSORY');
create type public.base_unit as enum ('dose', 'pcs');
create type public.pack_unit as enum ('vial', 'box', 'pcs');
create type public.rule_per as enum ('DOSE', 'VIAL');
create type public.request_status as enum ('PENDING', 'APPROVED', 'PARTIAL', 'REJECTED', 'DISPATCHED');
create type public.txn_type as enum ('RECEIVE', 'TRANSFER', 'REDISTRIBUTION', 'USAGE', 'WASTAGE', 'OPENING', 'ADJUSTMENT');
create type public.txn_status as enum ('POSTED', 'DISPATCHED', 'RECEIVED', 'RECEIVED_WITH_DIFF', 'CANCELLED');
create type public.line_condition as enum ('GOOD', 'DAMAGED');
create type public.wastage_reason as enum ('VVM', 'EXPIRED', 'BROKEN');
create type public.disc_reason as enum ('MISSING', 'DAMAGED', 'WRONG_ITEM', 'OTHER');
create type public.disc_resolution as enum ('PENDING', 'RETURNED', 'FOUND', 'LOST');
create type public.movement as enum (
  'OPENING', 'RECEIVED', 'TRANSFER_IN', 'TRANSFER_OUT', 'REDIST_IN', 'REDIST_OUT',
  'USED', 'OPEN_VIAL_WASTE', 'WASTAGE', 'ADJUSTMENT'
);
create type public.period_status as enum ('OPEN', 'CLOSED');

-- 'YYYY-MM' of a date; immutable so it can drive a generated column
create function app.period_of(d date) returns text
language sql immutable parallel safe
as $$ select to_char(d, 'YYYY-MM') $$;

-- ---------- 1. locations (a place is its own store) ----------
create table public.locations (
  id bigint generated always as identity primary key,
  code text not null unique,
  name text not null,
  parent_id bigint references public.locations (id),
  level public.location_level not null,
  facility_type public.facility_type,
  ownership public.ownership,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint region_has_no_parent check ((level = 'REGION') = (parent_id is null)),
  constraint facility_type_only_for_facility check ((level = 'FACILITY') = (facility_type is not null)),
  constraint ownership_only_for_hospital check ((facility_type is not distinct from 'HOSPITAL') = (ownership is not null))
);
create index locations_parent_idx on public.locations (parent_id);

-- HF and private hospital sit under a DCC; DCC and government hospital sit under the region
create function app.check_location_parent() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  parent_level public.location_level;
begin
  if new.parent_id is null then
    return new;
  end if;
  select level into parent_level from public.locations where id = new.parent_id;
  if new.level = 'DCC' and parent_level <> 'REGION' then
    raise exception 'LOCATION_RULE' using detail = 'A DCC sits directly under the region';
  elsif new.level = 'FACILITY' and new.ownership is not distinct from 'GOVERNMENT' and parent_level <> 'REGION' then
    raise exception 'LOCATION_RULE' using detail = 'A government hospital sits directly under the region';
  elsif new.level = 'FACILITY' and new.ownership is distinct from 'GOVERNMENT' and parent_level <> 'DCC' then
    raise exception 'LOCATION_RULE' using detail = 'A health facility or private hospital sits under a DCC';
  end if;
  return new;
end $$;
create trigger locations_parent_rule before insert or update of parent_id, level, ownership
  on public.locations for each row execute function app.check_location_parent();

-- ---------- 2. profiles (login = email + password via Supabase Auth) ----------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null unique check (email = lower(email)),
  full_name text not null,
  phone text,
  role public.user_role not null,
  location_id bigint not null references public.locations (id),
  permission_overrides jsonb not null default '{}'::jsonb check (jsonb_typeof(permission_overrides) = 'object'),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create index profiles_location_idx on public.profiles (location_id);

create function app.check_profile_role() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  lvl public.location_level;
begin
  select level into lvl from public.locations where id = new.location_id;
  if (new.role in ('ADMIN', 'REGION') and lvl <> 'REGION')
     or (new.role = 'DCC' and lvl <> 'DCC')
     or (new.role = 'FACILITY' and lvl <> 'FACILITY') then
    raise exception 'ROLE_LOCATION_MISMATCH' using detail = format('Role %s cannot work at a %s', new.role, lvl);
  end if;
  return new;
end $$;
create trigger profiles_role_rule before insert or update of role, location_id
  on public.profiles for each row execute function app.check_profile_role();

-- ---------- 3. items ----------
create table public.items (
  id bigint generated always as identity primary key,
  code text not null unique,
  name text not null unique,
  type public.item_type not null,
  parent_id bigint references public.items (id),
  base_unit public.base_unit not null,
  pack_unit public.pack_unit not null,
  pack_size int not null check (pack_size >= 1),
  sort_order int not null default 0,
  is_active boolean not null default true,
  constraint diluent_has_parent check ((type = 'DILUENT') = (parent_id is not null))
);

-- ---------- 4. accessory rules (qty always in the accessory base unit) ----------
create table public.item_accessory_rules (
  antigen_id bigint not null references public.items (id),
  accessory_id bigint not null references public.items (id),
  qty numeric(8, 2) not null check (qty > 0),
  per public.rule_per not null,
  primary key (antigen_id, accessory_id),
  check (antigen_id <> accessory_id)
);

-- ---------- 5. batches (lots) ----------
create table public.batches (
  id bigint generated always as identity primary key,
  item_id bigint not null references public.items (id),
  lot text not null,
  expiry date not null,
  unique (item_id, lot)
);
create index batches_item_expiry_idx on public.batches (item_id, expiry);

-- ---------- 6-7. requests ----------
create table public.stock_requests (
  id bigint generated always as identity primary key,
  ref text unique,
  from_location_id bigint not null references public.locations (id),
  to_location_id bigint not null references public.locations (id),
  status public.request_status not null default 'PENDING',
  note text,
  requested_by uuid not null references public.profiles (id),
  decided_by uuid references public.profiles (id),
  requested_at timestamptz not null default now(),
  decided_at timestamptz
);
create index stock_requests_from_idx on public.stock_requests (from_location_id, status);
create index stock_requests_to_idx on public.stock_requests (to_location_id, status);

create table public.stock_request_lines (
  request_id bigint not null references public.stock_requests (id) on delete cascade,
  item_id bigint not null references public.items (id),
  requested_vials int not null check (requested_vials > 0),
  approved_vials int check (approved_vials >= 0),
  primary key (request_id, item_id),
  check (approved_vials is null or approved_vials <= requested_vials)
);

-- ---------- 8. transactions ----------
create sequence app.txn_ref_seq;

create table public.stock_transactions (
  id bigint generated always as identity primary key,
  ref text not null unique,
  type public.txn_type not null,
  status public.txn_status not null,
  tran_date date not null,
  from_location_id bigint references public.locations (id),
  to_location_id bigint references public.locations (id),
  request_id bigint references public.stock_requests (id),
  batch_ref uuid,
  source text,
  reference_no text,
  is_late_entry boolean not null default false,
  edit_count smallint not null default 0 check (edit_count between 0 and 1),
  meta jsonb not null default '{}'::jsonb,
  remark text,
  dispatched_at timestamptz,
  received_by uuid references public.profiles (id),
  received_at timestamptz,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now()
);
create index stock_transactions_from_idx on public.stock_transactions (from_location_id, tran_date);
create index stock_transactions_to_idx on public.stock_transactions (to_location_id, status);
create index stock_transactions_batch_ref_idx on public.stock_transactions (batch_ref) where batch_ref is not null;
-- one usage per facility per day
create unique index usage_once_per_day on public.stock_transactions (from_location_id, tran_date)
  where type = 'USAGE' and status <> 'CANCELLED';

-- ---------- 9. lines ----------
create table public.stock_transaction_lines (
  id bigint generated always as identity primary key,
  transaction_id bigint not null references public.stock_transactions (id) on delete cascade,
  batch_id bigint not null references public.batches (id),
  vials int check (vials > 0),
  quantity int not null check (quantity > 0),
  received_quantity int check (received_quantity >= 0),
  condition public.line_condition,
  wastage_reason public.wastage_reason,
  check (received_quantity is null or received_quantity <= quantity)
);
create index stock_transaction_lines_txn_idx on public.stock_transaction_lines (transaction_id);

-- ---------- 10. usage lines (what the facility types, per antigen) ----------
create table public.usage_lines (
  transaction_id bigint not null references public.stock_transactions (id) on delete cascade,
  item_id bigint not null references public.items (id),
  good int not null default 0 check (good >= 0),
  waste_open_vial int not null default 0 check (waste_open_vial >= 0),
  waste_vvm int not null default 0 check (waste_vvm >= 0),
  waste_expired int not null default 0 check (waste_expired >= 0),
  waste_broken int not null default 0 check (waste_broken >= 0),
  primary key (transaction_id, item_id)
);

-- ---------- 11. discrepancies ----------
create table public.transfer_discrepancies (
  line_id bigint primary key references public.stock_transaction_lines (id) on delete cascade,
  reason public.disc_reason not null,
  resolution public.disc_resolution not null default 'PENDING',
  resolved_by uuid references public.profiles (id),
  resolved_at timestamptz,
  note text
);

-- ---------- 12. ledger (truth: append only) ----------
create table public.stock_ledger (
  id bigint generated always as identity primary key,
  transaction_id bigint not null references public.stock_transactions (id),
  location_id bigint not null references public.locations (id),
  batch_id bigint not null references public.batches (id),
  qty int not null check (qty <> 0),
  movement public.movement not null,
  tran_date date not null,
  period text generated always as (app.period_of(tran_date)) stored
);
create index stock_ledger_loc_batch_idx on public.stock_ledger (location_id, batch_id);
create index stock_ledger_period_idx on public.stock_ledger (period, movement);
create index stock_ledger_txn_idx on public.stock_ledger (transaction_id);

-- ---------- 13. balance (cache + lock target) ----------
create table public.stock_balance (
  location_id bigint not null references public.locations (id),
  batch_id bigint not null references public.batches (id),
  qty int not null default 0 check (qty >= 0),
  primary key (location_id, batch_id)
);

-- ---------- 14-16. admin ----------
create table public.periods (
  period text primary key check (period ~ '^\d{4}-\d{2}$'),
  status public.period_status not null default 'OPEN',
  closed_by uuid references public.profiles (id),
  closed_at timestamptz
);

create table public.report_remarks (
  location_id bigint not null references public.locations (id),
  item_id bigint not null references public.items (id),
  period text not null,
  remark text not null,
  primary key (location_id, item_id, period)
);

create table public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  user_id uuid,
  action text not null,
  table_name text,
  record_id text,
  old jsonb,
  new jsonb
);
create index audit_log_at_idx on public.audit_log (at desc);

-- ledger and audit log are append only, even for the service role
create function app.deny_change() returns trigger
language plpgsql
as $$
begin
  raise exception 'APPEND_ONLY' using detail = tg_table_name || ' rows cannot be changed or deleted';
end $$;
create trigger stock_ledger_append_only before update or delete on public.stock_ledger
  for each row execute function app.deny_change();
create trigger audit_log_append_only before update or delete on public.audit_log
  for each row execute function app.deny_change();
