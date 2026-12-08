-- Reports R1-R4 read real ledger data (no client-side numbers).
-- rpc_report_stock: one row per location x item in the caller's scope for a month (RLS applies:
-- security invoker). Every column is in base units (doses / pcs) and comes from stock_ledger:
--   opening        = ledger sum before the month
--   received       = RECEIVED + OPENING in the month
--   transfer_in    = TRANSFER_IN            transfer_out = TRANSFER_OUT (positive)
--   redist_in      = REDIST_IN              redist_out   = REDIST_OUT   (positive)
--   used           = USED (positive)        open_vial    = OPEN_VIAL_WASTE (positive)
--   waste_vvm / waste_expired = reasons typed on usage lines and wastage lines
--   waste_other    = WASTAGE - vvm - expired (broken, damaged on receipt)
--   adjustment     = ADJUSTMENT (signed)
--   closing        = ledger sum up to the end of the month
-- so: opening + received + transfer_in - transfer_out + redist_in - redist_out - used - open_vial
--     - waste_vvm - waste_expired - waste_other + adjustment = closing

create function public.rpc_report_stock(p_period text)
returns table (
  location_id bigint, item_id bigint,
  opening bigint, received bigint, transfer_in bigint, transfer_out bigint, redist_in bigint, redist_out bigint,
  used bigint, open_vial bigint, waste_vvm bigint, waste_expired bigint, waste_other bigint, adjustment bigint, closing bigint
)
language sql stable security invoker
set search_path = ''
as $$
  with l as (
    select sl.location_id, b.item_id, sl.period, sl.movement, sl.qty::bigint as qty
    from public.stock_ledger sl
    join public.batches b on b.id = sl.batch_id
    where sl.period <= p_period
  ),
  m as (
    select l.location_id, l.item_id,
      coalesce(sum(qty) filter (where period < p_period), 0) as opening,
      coalesce(sum(qty) filter (where period = p_period and movement in ('RECEIVED', 'OPENING')), 0) as received,
      coalesce(sum(qty) filter (where period = p_period and movement = 'TRANSFER_IN'), 0) as transfer_in,
      coalesce(-sum(qty) filter (where period = p_period and movement = 'TRANSFER_OUT'), 0) as transfer_out,
      coalesce(sum(qty) filter (where period = p_period and movement = 'REDIST_IN'), 0) as redist_in,
      coalesce(-sum(qty) filter (where period = p_period and movement = 'REDIST_OUT'), 0) as redist_out,
      coalesce(-sum(qty) filter (where period = p_period and movement = 'USED'), 0) as used,
      coalesce(-sum(qty) filter (where period = p_period and movement = 'OPEN_VIAL_WASTE'), 0) as open_vial,
      coalesce(-sum(qty) filter (where period = p_period and movement = 'WASTAGE'), 0) as wastage,
      coalesce(sum(qty) filter (where period = p_period and movement = 'ADJUSTMENT'), 0) as adjustment,
      coalesce(sum(qty), 0) as closing
    from l
    group by l.location_id, l.item_id
  ),
  w as (
    select t.from_location_id as location_id, u.item_id, u.waste_vvm::bigint as vvm, u.waste_expired::bigint as exp
    from public.stock_transactions t
    join public.usage_lines u on u.transaction_id = t.id
    where t.type = 'USAGE' and t.status <> 'CANCELLED' and app.period_of(t.tran_date) = p_period
    union all
    select t.from_location_id, b.item_id,
      case when ln.wastage_reason = 'VVM' then ln.quantity else 0 end::bigint,
      case when ln.wastage_reason = 'EXPIRED' then ln.quantity else 0 end::bigint
    from public.stock_transactions t
    join public.stock_transaction_lines ln on ln.transaction_id = t.id
    join public.batches b on b.id = ln.batch_id
    where t.type = 'WASTAGE' and t.status <> 'CANCELLED' and app.period_of(t.tran_date) = p_period
  ),
  wr as (
    select w.location_id, w.item_id, sum(vvm)::bigint as vvm, sum(exp)::bigint as exp from w group by w.location_id, w.item_id
  )
  select m.location_id, m.item_id,
    m.opening, m.received, m.transfer_in, m.transfer_out, m.redist_in, m.redist_out, m.used, m.open_vial,
    least(coalesce(wr.vvm, 0), m.wastage),
    least(coalesce(wr.exp, 0), greatest(m.wastage - coalesce(wr.vvm, 0), 0)),
    greatest(m.wastage - coalesce(wr.vvm, 0) - coalesce(wr.exp, 0), 0),
    m.adjustment, m.closing
  from m
  left join wr on wr.location_id = m.location_id and wr.item_id = m.item_id
$$;

-- R3: doses sent (TRANSFER, not cancelled) from a location to each direct child in a month
create function public.rpc_report_distribution(p_period text, p_from bigint)
returns table (to_location_id bigint, item_id bigint, qty bigint)
language sql stable security invoker
set search_path = ''
as $$
  select t.to_location_id, b.item_id, sum(ln.quantity)::bigint
  from public.stock_transactions t
  join public.stock_transaction_lines ln on ln.transaction_id = t.id
  join public.batches b on b.id = ln.batch_id
  where t.type = 'TRANSFER' and t.status <> 'CANCELLED' and t.from_location_id = p_from
    and app.period_of(t.tran_date) = p_period
  group by t.to_location_id, b.item_id
$$;

-- R1 remarks: save (empty text removes it). Open months only, own scope only.
create function public.rpc_remark_save(p_location bigint, p_item bigint, p_period text, p_remark text)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
  v_me public.profiles := app.require('report.view');
begin
  if not app.in_scope(p_location) then perform app.err('FORBIDDEN'); end if;
  if p_period !~ '^\d{4}-\d{2}$' then perform app.err('INVALID_PERIOD'); end if;
  if exists (select 1 from public.periods where period = p_period and status = 'CLOSED') then
    perform app.err('PERIOD_CLOSED', p_period);
  end if;
  if coalesce(trim(p_remark), '') = '' then
    delete from public.report_remarks where location_id = p_location and item_id = p_item and period = p_period;
  else
    insert into public.report_remarks (location_id, item_id, period, remark)
    values (p_location, p_item, p_period, trim(p_remark))
    on conflict (location_id, item_id, period) do update set remark = excluded.remark;
  end if;
  perform app.audit('report.remark', 'report_remarks', p_location || '/' || p_item || '/' || p_period, null,
    jsonb_build_object('remark', nullif(trim(p_remark), ''), 'by', v_me.id));
end $$;

grant execute on function app.period_of(date) to authenticated;
revoke execute on function
  public.rpc_report_stock(text),
  public.rpc_report_distribution(text, bigint),
  public.rpc_remark_save(bigint, bigint, text, text)
from public, anon;
grant execute on function
  public.rpc_report_stock(text),
  public.rpc_report_distribution(text, bigint),
  public.rpc_remark_save(bigint, bigint, text, text)
to authenticated;
