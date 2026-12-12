-- Stock test for edit and delete by managers (20261212000017_manager_full_access.sql).
--
-- After every step it compares the stock of EVERY store and lot with the stock before the step:
-- the change must be exactly what the step should do, every other store and lot must be unchanged,
-- and the ledger must still add up to the balances (app.check_invariants). A refused step must
-- change nothing at all. The first failure stops the run with "FAIL <step>: expected ... got ...".
--
-- Run on an EMPTY throwaway database with every migration applied (never on the real project), e.g.:
--   docker run -d --rm --name amstest -e POSTGRES_PASSWORD=postgres public.ecr.aws/supabase/postgres:17.12.0.006
--   for f in supabase/migrations/*.sql; do docker exec -i amstest psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q < "$f"; done
--   docker exec -i amstest psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q < supabase/tests/manager_full_access_test.sql
--   docker rm -f amstest
-- Prints one "PASS ..." line per check and "ALL PASSED" at the end.

\set ON_ERROR_STOP 1
\set QUIET 1
set client_min_messages = notice;

-- ---------- fixture: Region > DCC A > HF A1, Region > DCC B; two vaccines; four people ----------
insert into public.locations (id, name, level, parent_id, facility_type) overriding system value values
  (1, 'Region', 'REGION', null, null),
  (2, 'DCC A', 'DCC', 1, null),
  (3, 'DCC B', 'DCC', 1, null),
  (4, 'HF A1', 'FACILITY', 2, 'HF');
select setval(pg_get_serial_sequence('public.locations', 'id'), 100);
insert into public.items (id, name, type, base_unit, pack_unit, pack_size) overriding system value values
  (10, 'Penta', 'ANTIGEN', 'dose', 'vial', 10),
  (11, 'BCG', 'ANTIGEN', 'dose', 'vial', 20);
select setval(pg_get_serial_sequence('public.items', 'id'), 100);
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'region@test.local'),
  ('00000000-0000-0000-0000-0000000000a2', 'admin@test.local'),
  ('00000000-0000-0000-0000-0000000000a3', 'dcc@test.local'),
  ('00000000-0000-0000-0000-0000000000a4', 'hf@test.local');
insert into public.profiles (id, email, full_name, role, location_id) values
  ('00000000-0000-0000-0000-0000000000a1', 'region@test.local', 'Region store', 'REGION', 1),
  ('00000000-0000-0000-0000-0000000000a2', 'admin@test.local', 'Admin', 'ADMIN', 1),
  ('00000000-0000-0000-0000-0000000000a3', 'dcc@test.local', 'DCC A store', 'DCC', 2),
  ('00000000-0000-0000-0000-0000000000a4', 'hf@test.local', 'HF A1 nurse', 'FACILITY', 4);

-- ---------- helpers ----------
create temp table snap (location_id bigint, batch_id bigint, qty int);

-- act as someone (auth.uid() reads this)
create function pg_temp.as_user(p_who text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', case p_who
    when 'region' then '00000000-0000-0000-0000-0000000000a1'
    when 'admin' then '00000000-0000-0000-0000-0000000000a2'
    when 'dcc' then '00000000-0000-0000-0000-0000000000a3'
    when 'hf' then '00000000-0000-0000-0000-0000000000a4' end, false)
$$;

create function pg_temp.take() returns void language sql as $$
  truncate snap; insert into snap select location_id, batch_id, qty from public.stock_balance;
$$;

-- what changed since take(): {"<place>/<lot>": change in doses}
create function pg_temp.diff() returns jsonb language sql as $$
  select coalesce(jsonb_object_agg(l.name || '/' || b.lot, d.delta), '{}'::jsonb)
  from (
    select coalesce(n.location_id, o.location_id) as loc, coalesce(n.batch_id, o.batch_id) as bat,
           coalesce(n.qty, 0) - coalesce(o.qty, 0) as delta
    from public.stock_balance n
    full join snap o on o.location_id = n.location_id and o.batch_id = n.batch_id
  ) d
  join public.locations l on l.id = d.loc
  join public.batches b on b.id = d.bat
  where d.delta <> 0
$$;

create function pg_temp.expect(p_step text, p_want jsonb) returns void language plpgsql as $$
declare
  v_got jsonb := pg_temp.diff();
begin
  if v_got <> p_want then
    raise exception 'FAIL %: expected % got %', p_step, p_want, v_got;
  end if;
  if exists (select 1 from app.check_invariants()) then
    raise exception 'FAIL %: ledger no longer adds up to the balances', p_step;
  end if;
  if exists (select 1 from public.stock_balance where qty < 0) then
    raise exception 'FAIL %: a balance went below zero', p_step;
  end if;
  raise notice 'PASS %', p_step;
  perform pg_temp.take();
end $$;

-- p_sql must fail with p_code and change nothing
create function pg_temp.refused(p_step text, p_sql text, p_code text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm <> p_code then
      raise exception 'FAIL %: expected error % got %', p_step, p_code, sqlerrm;
    end if;
    perform pg_temp.expect(p_step || ' (refused ' || p_code || ', nothing changed)', '{}'::jsonb);
    return;
  end;
  raise exception 'FAIL %: expected error % but it went through', p_step, p_code;
end $$;

create function pg_temp.ok(p_step text, p_cond boolean) returns void language plpgsql as $$
begin
  if not coalesce(p_cond, false) then raise exception 'FAIL %', p_step; end if;
  raise notice 'PASS %', p_step;
end $$;

create function pg_temp.txn(p_ref text) returns bigint language sql as $$ select id from public.stock_transactions where ref = p_ref $$;
create function pg_temp.lot(p_lot text) returns bigint language sql as $$ select id from public.batches where lot = p_lot $$;
create function pg_temp.status(p_ref text) returns text language sql as $$ select status::text from public.stock_transactions where ref = p_ref $$;
-- a deleted document must leave nothing behind in the ledger
create function pg_temp.net_zero(p_ref text) returns boolean language sql as $$
  select not exists (select 1 from public.stock_ledger where transaction_id = pg_temp.txn(p_ref)
                     group by location_id, batch_id having sum(qty) <> 0)
$$;

select pg_temp.take();

-- ---------- receipts ----------
select pg_temp.as_user('region');
select public.rpc_receive('[{"item_id":10,"lot":"L1","expiry":"2030-01-01","vials":50},{"item_id":11,"lot":"B1","expiry":"2030-01-01","vials":10}]', 'UNICEF') as r1 \gset
select pg_temp.expect('receive R1: Penta L1 50 vials + BCG B1 10 vials into Region', '{"Region/L1":500,"Region/B1":200}');
select public.rpc_receive('[{"item_id":10,"lot":"L2","expiry":"2031-01-01","vials":10}]', 'WHO') as r2 \gset
select pg_temp.expect('receive R2: Penta L2 10 vials into Region', '{"Region/L2":100}');

-- ---------- delete a transfer still on the way ----------
select public.rpc_dispatch(2, jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L1'), 'vials', 10))) as t1 \gset
select pg_temp.expect('send T1: 10 vials L1 Region -> DCC A (in transit)', '{"Region/L1":-100}');
select public.rpc_txn_delete(pg_temp.txn(:'t1'), 'wrong place');
select pg_temp.expect('delete T1 in transit: vials back at Region, DCC A untouched', '{"Region/L1":100}');
select pg_temp.ok('T1 is CANCELLED and its ledger nets to zero', pg_temp.status(:'t1') = 'CANCELLED' and pg_temp.net_zero(:'t1'));
select pg_temp.refused('delete T1 twice', format('select public.rpc_txn_delete(%s)', pg_temp.txn(:'t1')), 'ALREADY_CANCELLED');

-- ---------- edit a received transfer ----------
select public.rpc_dispatch(2, jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L1'), 'vials', 20))) as t2 \gset
select pg_temp.expect('send T2: 20 vials L1 Region -> DCC A', '{"Region/L1":-200}');
select pg_temp.as_user('dcc');
select public.rpc_confirm(pg_temp.txn(:'t2'));
select pg_temp.expect('DCC A accepts T2', '{"DCC A/L1":200}');
select pg_temp.as_user('region');
select public.rpc_transfer_edit(pg_temp.txn(:'t2'), jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L1'), 'vials', 15)));
select pg_temp.expect('edit T2 20 -> 15 vials: 50 doses back to Region, off DCC A', '{"Region/L1":50,"DCC A/L1":-50}');
select public.rpc_transfer_edit(pg_temp.txn(:'t2'), jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L1'), 'vials', 15)), 3);
select pg_temp.expect('edit T2 destination DCC A -> DCC B: moves from A to B only', '{"DCC A/L1":-150,"DCC B/L1":150}');
select public.rpc_transfer_edit(pg_temp.txn(:'t2'), jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L1'), 'vials', 15)), null, false);
select pg_temp.expect('edit T2 to not received: off DCC B, Region unchanged', '{"DCC B/L1":-150}');
select pg_temp.ok('T2 is back in transit', pg_temp.status(:'t2') = 'DISPATCHED');
select public.rpc_transfer_edit(pg_temp.txn(:'t2'),
  jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L1'), 'vials', 15), jsonb_build_object('batch_id', pg_temp.lot('B1'), 'vials', 2)), null, true);
select pg_temp.expect('edit T2 received again + add 2 vials BCG', '{"DCC B/L1":150,"DCC B/B1":40,"Region/B1":-40}');
select public.rpc_transfer_edit(pg_temp.txn(:'t2'),
  jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L2'), 'vials', 10), jsonb_build_object('batch_id', pg_temp.lot('B1'), 'vials', 2)));
select pg_temp.expect('edit T2 Penta lot L1 15 vials -> L2 10 vials, BCG kept',
  '{"Region/L1":150,"Region/L2":-100,"DCC B/L1":-150,"DCC B/L2":100}');
select pg_temp.refused('edit T2 to more than Region has',
  format('select public.rpc_transfer_edit(%s, %L)', pg_temp.txn(:'t2'), jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L2'), 'vials', 11))),
  'INSUFFICIENT_STOCK');

-- ---------- edit / delete a receipt ----------
select pg_temp.refused('delete R2 whose vials were all sent on', format('select public.rpc_txn_delete(%s)', pg_temp.txn(:'r2')), 'INSUFFICIENT_STOCK');
select pg_temp.refused('edit R2 below what was sent on',
  format('select public.rpc_receive_edit(%s, %L)', pg_temp.txn(:'r2'), '[{"item_id":10,"lot":"L2","expiry":"2031-01-01","vials":5}]'), 'INSUFFICIENT_STOCK');
select public.rpc_receive_edit(pg_temp.txn(:'r2'), '[{"item_id":10,"lot":"L2","expiry":"2031-01-01","vials":12}]');
select pg_temp.expect('edit R2 10 -> 12 vials', '{"Region/L2":20}');
select public.rpc_receive_edit(pg_temp.txn(:'r1'), '[{"item_id":10,"lot":"L1","expiry":"2030-01-01","vials":40},{"item_id":11,"lot":"B1","expiry":"2030-01-01","vials":8}]');
select pg_temp.expect('edit R1 Penta 50 -> 40, BCG 10 -> 8', '{"Region/L1":-100,"Region/B1":-40}');
select pg_temp.refused('edit R1 with a wrong expiry for lot L1',
  format('select public.rpc_receive_edit(%s, %L)', pg_temp.txn(:'r1'), '[{"item_id":10,"lot":"L1","expiry":"2029-01-01","vials":40}]'), 'LOT_EXPIRY_MISMATCH');
select public.rpc_receive_edit(pg_temp.txn(:'r1'), '[{"item_id":10,"lot":"L3","expiry":"2032-01-01","vials":40},{"item_id":11,"lot":"B1","expiry":"2030-01-01","vials":8}]', 'Federal MoH');
select pg_temp.expect('edit R1 lot L1 -> new lot L3', '{"Region/L1":-400,"Region/L3":400}');
select pg_temp.ok('R1 source changed', (select source from public.stock_transactions where ref = :'r1') = 'Federal MoH');

-- ---------- stock that moved further down cannot be pulled back ----------
select public.rpc_dispatch(2, jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L3'), 'vials', 10))) as t3 \gset
select pg_temp.expect('send T3: 10 vials L3 Region -> DCC A', '{"Region/L3":-100}');
select pg_temp.as_user('dcc');
select public.rpc_confirm(pg_temp.txn(:'t3'));
select pg_temp.expect('DCC A accepts T3', '{"DCC A/L3":100}');
select pg_temp.as_user('hf');
select public.rpc_request_create('[{"item_id":10,"vials":5}]') as rq1 \gset
select pg_temp.expect('HF A1 asks DCC A for 5 vials (no stock moves)', '{}');
select pg_temp.as_user('dcc');
select public.rpc_request_approve_send((select id from public.stock_requests where ref = :'rq1'), '[{"item_id":10,"vials":5}]') as t4 \gset
select pg_temp.expect('DCC A approves and sends T4: 5 vials to HF A1', '{"DCC A/L3":-50,"HF A1/L3":50}');
select pg_temp.as_user('region');
select pg_temp.refused('delete T3 after DCC A sent half on', format('select public.rpc_txn_delete(%s)', pg_temp.txn(:'t3')), 'INSUFFICIENT_STOCK');
select pg_temp.refused('edit T3 down to 4 vials (DCC A has only 5)',
  format('select public.rpc_transfer_edit(%s, %L)', pg_temp.txn(:'t3'), jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L3'), 'vials', 4))), 'INSUFFICIENT_STOCK');
select public.rpc_transfer_edit(pg_temp.txn(:'t3'), jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L3'), 'vials', 5)));
select pg_temp.expect('edit T3 down to 5 vials', '{"Region/L3":50,"DCC A/L3":-50}');

-- ---------- usage: manager edits (more than once) and deletes ----------
select pg_temp.as_user('hf');
select public.rpc_usage_save('[{"item_id":10,"good":20,"waste_vvm":10}]') as u1 \gset
select pg_temp.expect('HF A1 usage: 20 given + 10 wasted', '{"HF A1/L3":-30}');
select pg_temp.as_user('region');
select public.rpc_usage_edit(pg_temp.txn(:'u1'), '[{"item_id":10,"good":10}]');
select pg_temp.expect('Region edits usage to 10 given', '{"HF A1/L3":20}');
select public.rpc_usage_edit(pg_temp.txn(:'u1'), '[{"item_id":10,"good":5}]');
select pg_temp.expect('Region edits usage a second time to 5 given', '{"HF A1/L3":5}');
select public.rpc_txn_delete(pg_temp.txn(:'u1'));
select pg_temp.expect('delete usage: doses back at HF A1', '{"HF A1/L3":5}');
select pg_temp.ok('usage ledger nets to zero', pg_temp.net_zero(:'u1'));

-- ---------- delete a transfer sent against a request ----------
select public.rpc_txn_delete(pg_temp.txn(:'t4'));
select pg_temp.expect('delete T4: off HF A1, back to DCC A', '{"HF A1/L3":-50,"DCC A/L3":50}');
select pg_temp.ok('request goes back to PENDING with no approval',
  (select status from public.stock_requests where ref = :'rq1') = 'PENDING'
  and not exists (select 1 from public.stock_request_lines l join public.stock_requests r on r.id = l.request_id where r.ref = :'rq1' and l.approved_vials is not null));

-- ---------- wastage and redistribution ----------
select public.rpc_wastage(pg_temp.lot('L3'), 20, 'BROKEN') as w1 \gset
select pg_temp.expect('Region wastes 20 doses L3', '{"Region/L3":-20}');
select public.rpc_txn_delete(pg_temp.txn(:'w1'));
select pg_temp.expect('delete wastage: doses back', '{"Region/L3":20}');
select public.rpc_dispatch(3, jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L3'), 'vials', 5)), null, 2) as d1 \gset
select pg_temp.expect('redistribute 5 vials DCC A -> DCC B', '{"DCC A/L3":-50}');
select public.rpc_transfer_edit(pg_temp.txn(:'d1'), jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L3'), 'vials', 3)), null, true);
select pg_temp.expect('edit redistribution to 3 vials, received', '{"DCC A/L3":20,"DCC B/L3":30}');
select public.rpc_txn_delete(pg_temp.txn(:'d1'));
select pg_temp.expect('delete redistribution', '{"DCC A/L3":30,"DCC B/L3":-30}');

-- ---------- only managers ----------
select pg_temp.as_user('dcc');
select pg_temp.refused('DCC tries to edit a transfer',
  format('select public.rpc_transfer_edit(%s, %L)', pg_temp.txn(:'t3'), jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L3'), 'vials', 1))), 'FORBIDDEN');
select pg_temp.refused('DCC tries to delete a transfer', format('select public.rpc_txn_delete(%s)', pg_temp.txn(:'t3')), 'FORBIDDEN');
select pg_temp.refused('DCC tries to edit a request',
  format('select public.rpc_request_edit((select id from public.stock_requests where ref = %L), %L)', :'rq1', '[{"item_id":10,"vials":1}]'), 'FORBIDDEN');
select pg_temp.as_user('hf');
select pg_temp.refused('facility tries to delete a receipt', format('select public.rpc_txn_delete(%s)', pg_temp.txn(:'r1')), 'FORBIDDEN');

-- ---------- closed month ----------
select pg_temp.as_user('region');
select public.rpc_period_close(app.period_of(app.today()));
select pg_temp.refused('delete in a closed month', format('select public.rpc_txn_delete(%s)', pg_temp.txn(:'t3')), 'PERIOD_CLOSED');
select pg_temp.refused('edit in a closed month',
  format('select public.rpc_transfer_edit(%s, %L)', pg_temp.txn(:'t3'), jsonb_build_array(jsonb_build_object('batch_id', pg_temp.lot('L3'), 'vials', 2))), 'PERIOD_CLOSED');
select public.rpc_period_reopen(app.period_of(app.today()), 'test reopen');

-- ---------- the administrator can do the same ----------
select pg_temp.as_user('admin');
select public.rpc_txn_delete(pg_temp.txn(:'t3'));
select pg_temp.expect('admin deletes T3', '{"Region/L3":50,"DCC A/L3":-50}');

-- ---------- requests ----------
select pg_temp.as_user('region');
select public.rpc_request_edit((select id from public.stock_requests where ref = :'rq1'), '[{"item_id":10,"vials":7},{"item_id":11,"vials":1}]', 'changed');
select pg_temp.ok('request edited to Penta 7 + BCG 1',
  (select jsonb_object_agg(l.item_id, l.requested_vials) from public.stock_request_lines l join public.stock_requests r on r.id = l.request_id where r.ref = :'rq1')
  = '{"10":7,"11":1}');
select public.rpc_request_delete((select id from public.stock_requests where ref = :'rq1'));
select pg_temp.ok('request deleted, its cancelled transfer kept without the link',
  not exists (select 1 from public.stock_requests where ref = :'rq1')
  and (select request_id from public.stock_transactions where ref = :'t4') is null);
select pg_temp.expect('request edit and delete moved no stock', '{}');

-- ---------- grants ----------
select pg_temp.ok('signed-in users may call the new functions, anonymous may not',
  has_function_privilege('authenticated', 'public.rpc_txn_delete(bigint, text)', 'execute')
  and has_function_privilege('authenticated', 'public.rpc_transfer_edit(bigint, jsonb, bigint, boolean, text)', 'execute')
  and has_function_privilege('authenticated', 'public.rpc_receive_edit(bigint, jsonb, text, text)', 'execute')
  and not has_function_privilege('anon', 'public.rpc_txn_delete(bigint, text)', 'execute')
  and not has_function_privilege('anon', 'public.rpc_transfer_edit(bigint, jsonb, bigint, boolean, text)', 'execute')
  and not has_function_privilege('authenticated', 'app.stock_repost(bigint, jsonb)', 'execute'));

-- ---------- final: every cancelled document left nothing behind ----------
select pg_temp.ok('every deleted document nets to zero in the ledger',
  not exists (select 1 from public.stock_ledger g join public.stock_transactions t on t.id = g.transaction_id
              where t.status = 'CANCELLED' group by g.transaction_id, g.location_id, g.batch_id having sum(g.qty) <> 0));
select pg_temp.ok('ledger equals balances everywhere', not exists (select 1 from app.check_invariants()));
\echo ALL PASSED
