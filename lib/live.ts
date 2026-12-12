"use client";
// Loads the signed-in user's data from Supabase and puts it into the in-memory collections the screens
// already read (lib/model.ts shapes). Row level security decides what comes back, so every user only
// receives their own place and the places below it.
// Ids: every record uses its database id as a string ("12"); RPCs take the number (locDb / itemDb).
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  TODAY, antigens, audit, rules, balances, batches, discrepancies, facilitiesMissingUsage, items, locations, periods,
  receipts, requests, transfers, trend, users, flows,
  type Balance, type Batch, type Flow, type Discrepancy, type Item, type Location, type Receipt, type StockRequest, type SupplyRule, type Transfer, type User,
} from "./model";

/** screen id ("12") → database id (12), checked against what was loaded */
const locationIds = new Map<string, number>();
const itemIds = new Map<string, number>();
export const locDb = (key: string) => {
  const id = locationIds.get(key);
  if (id === undefined) throw new Error(`Unknown location ${key}`);
  return id;
};
export const itemDb = (key: string) => {
  const id = itemIds.get(key);
  if (id === undefined) throw new Error(`Unknown item ${key}`);
  return id;
};

/** database id → screen id, or undefined when the record was not loaded (reverse of locDb / itemDb) */
export const locCodeOf = (id: number) => (locationIds.has(String(id)) ? String(id) : undefined);
export const itemCodeOf = (id: number) => (itemIds.has(String(id)) ? String(id) : undefined);

function replace<T>(target: T[], next: unknown[]) {
  target.splice(0, target.length, ...(next as T[]));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function lastMonths(n: number) {
  const [y, m] = TODAY.split("-").map(Number);
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

type Row = Record<string, unknown>;

async function rows<T = Row>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
}

async function allRows(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const got = await rows(page(from, from + 999));
    out.push(...got);
    if (got.length < 1000) return out;
  }
}

export async function loadLive(sb: SupabaseClient, me: { locationId: number }) {
  const months = lastMonths(12);
  const [locs, its, bats, bal, txns, reqs, profs, usageToday, ledger, pers, ruls, rcvs] = await Promise.all([
    rows(sb.from("locations").select("id, name, parent_id, level, facility_type, ownership, is_active").order("id")),
    rows(sb.from("items").select("id, name, type, parent_id, base_unit, pack_unit, pack_size, is_active").order("id")),
    rows(sb.from("batches").select("id, item_id, lot, expiry")),
    rows(sb.from("stock_balance").select("location_id, batch_id, qty").gt("qty", 0)),
    rows(
      sb
        .from("stock_transactions")
        .select(
          "id, ref, type, status, from_location_id, to_location_id, dispatched_at, received_at, created_by, " +
            "lines:stock_transaction_lines(id, batch_id, vials, quantity, received_quantity, disc:transfer_discrepancies(reason, resolution))",
        )
        .in("type", ["TRANSFER", "REDISTRIBUTION"])
        .neq("status", "CANCELLED")
        .order("dispatched_at", { ascending: false })
        .limit(300),
    ),
    rows(
      sb
        .from("stock_requests")
        .select("id, ref, from_location_id, to_location_id, status, note, requested_at, requested_by, lines:stock_request_lines(item_id, requested_vials, approved_vials)")
        .order("requested_at", { ascending: false })
        .limit(300),
    ),
    rows(sb.from("profiles").select("id, email, full_name, phone, role, location_id, is_active")),
    rows(sb.from("stock_transactions").select("from_location_id").eq("type", "USAGE").eq("tran_date", TODAY).neq("status", "CANCELLED")),
    // the server returns at most 1000 rows a call, so read the ledger page by page
    allRows((a, b) =>
      sb
        .from("stock_ledger")
        .select("id, location_id, batch_id, period, tran_date, movement, qty")
        .gte("period", months[0])
        // every movement but the month's opening row, so the dashboard can rebuild the stock day by day
        .neq("movement", "OPENING")
        .order("id")
        .range(a, b),
    ),
    rows(sb.from("periods").select("period, status, closed_by, closed_at").order("period", { ascending: false })),
    rows(sb.from("item_accessory_rules").select("antigen_id, accessory_id, qty, per")),
    // stock taken in from outside (Receive tab history)
    rows(
      sb
        .from("stock_transactions")
        .select("id, ref, to_location_id, source, created_at, created_by, lines:stock_transaction_lines(batch_id, vials, quantity)")
        .eq("type", "RECEIVE")
        .neq("status", "CANCELLED")
        .order("created_at", { ascending: false })
        .limit(300),
    ),
  ]);

  const locCode = new Map<number, string>(locs.map((l) => [l.id as number, String(l.id)]));
  const itemCode = new Map<number, string>(its.map((i) => [i.id as number, String(i.id)]));
  const itemPack = new Map<string, number>(its.map((i) => [String(i.id), i.pack_size as number]));
  const batchItem = new Map<string, string>(bats.map((b) => [String(b.id), itemCode.get(b.item_id as number)!]));
  const batchLot = new Map<string, string>(bats.map((b) => [String(b.id), b.lot as string]));
  const nameOf = new Map<string, string>(profs.map((p) => [p.id as string, p.full_name as string]));
  locationIds.clear();
  locs.forEach((l) => locationIds.set(String(l.id), l.id as number));
  itemIds.clear();
  its.forEach((i) => itemIds.set(String(i.id), i.id as number));

  replace<Location>(
    locations,
    locs.map((l) => ({
      id: String(l.id),
      name: l.name,
      level: l.level,
      parentId: l.parent_id ? locCode.get(l.parent_id as number) : null,
      facilityType: l.facility_type ?? undefined,
      ownership: l.ownership ?? undefined,
      active: l.is_active,
    })),
  );
  const itemRows: Item[] = its.map((i) => ({
    id: String(i.id),
    name: i.name as string,
    type: i.type as Item["type"],
    parentId: i.parent_id ? itemCode.get(i.parent_id as number) : undefined,
    baseUnit: i.base_unit as string,
    packUnit: i.pack_unit as string,
    packSize: i.pack_size as number,
  }));
  replace<Item>(items, itemRows);
  replace<Item>(antigens, itemRows.filter((i) => i.type === "ANTIGEN"));
  replace<SupplyRule>(
    rules,
    ruls.map((r) => ({ antigenId: String(r.antigen_id), itemId: String(r.accessory_id), qty: Number(r.qty), per: r.per as SupplyRule["per"] })),
  );
  replace<Batch>(batches, bats.map((b) => ({ id: String(b.id), itemId: itemCode.get(b.item_id as number), lot: b.lot, expiry: b.expiry })));
  replace<Balance>(balances, bal.map((b) => ({ storeId: locCode.get(b.location_id as number), batchId: String(b.batch_id), doses: b.qty })));

  type TxnRow = Row & { lines: (Row & { disc: Row | Row[] | null })[] };
  const txnRows = txns as TxnRow[];
  replace<Transfer>(
    transfers,
    txnRows.map((t) => ({
      id: String(t.id),
      ref: t.ref,
      kind: t.type,
      fromId: locCode.get(t.from_location_id as number),
      toId: locCode.get(t.to_location_id as number),
      status: t.status === "RECEIVED_WITH_DIFF" ? "RECEIVED_WITH_DISCREPANCY" : t.status,
      dispatchedAt: String(t.dispatched_at ?? ""),
      receivedAt: (t.received_at as string) ?? undefined,
      by: nameOf.get(t.created_by as string) ?? "",
      lines: t.lines.map((l) => {
        const itemId = batchItem.get(String(l.batch_id))!;
        const pack = itemPack.get(itemId) ?? 1;
        return {
          lineId: l.id,
          itemId,
          batchId: String(l.batch_id),
          vials: (l.vials as number) ?? Math.round((l.quantity as number) / pack),
          receivedVials: l.received_quantity == null ? undefined : (l.received_quantity as number) / pack,
        };
      }),
    })),
  );

  const resolutionMap: Record<string, Discrepancy["resolution"]> = { PENDING: "PENDING", RETURNED: "RETURNED_TO_SENDER", FOUND: "FOUND", LOST: "LOST" };
  replace<Discrepancy>(
    discrepancies,
    txnRows.flatMap((t) =>
      t.lines
        .map((l) => ({ l, d: Array.isArray(l.disc) ? l.disc[0] : l.disc }))
        .filter(({ d }) => !!d)
        .map(({ l, d }) => {
          const itemId = batchItem.get(String(l.batch_id))!;
          const pack = itemPack.get(itemId) ?? 1;
          return {
            id: String(l.id),
            transferRef: t.ref,
            fromId: locCode.get(t.from_location_id as number),
            toId: locCode.get(t.to_location_id as number),
            itemId,
            lot: batchLot.get(String(l.batch_id)),
            sentVials: (l.quantity as number) / pack,
            receivedVials: ((l.received_quantity as number) ?? 0) / pack,
            reason: d!.reason,
            resolution: resolutionMap[d!.resolution as string],
          };
        }),
    ),
  );

  replace<Receipt>(
    receipts,
    (rcvs as (Row & { lines: Row[] })[]).map((r) => ({
      id: String(r.id),
      ref: String(r.ref ?? `RC-${r.id}`),
      locId: locCode.get(r.to_location_id as number)!,
      source: (r.source as string) ?? "",
      at: String(r.created_at ?? ""),
      by: nameOf.get(r.created_by as string) ?? "",
      lines: r.lines.map((l) => {
        const itemId = batchItem.get(String(l.batch_id))!;
        const pack = itemPack.get(itemId) ?? 1;
        return { itemId, batchId: String(l.batch_id), vials: (l.vials as number) ?? Math.round((l.quantity as number) / pack) };
      }),
    })),
  );

  type ReqRow = Row & { lines: Row[] };
  replace<StockRequest>(
    requests,
    (reqs as ReqRow[]).map((r) => ({
      id: String(r.id),
      ref: r.ref ?? `RQ-${r.id}`,
      fromId: locCode.get(r.from_location_id as number),
      toId: locCode.get(r.to_location_id as number),
      status: r.status === "PARTIAL" ? "PARTIALLY_APPROVED" : r.status,
      requestedAt: r.requested_at,
      by: nameOf.get(r.requested_by as string) ?? "",
      note: (r.note as string) ?? undefined,
      lines: r.lines.map((l) => ({ itemId: itemCode.get(l.item_id as number), vials: l.requested_vials, approvedVials: (l.approved_vials as number) ?? undefined })),
    })),
  );

  replace<User>(
    users,
    profs.map((p) => ({
      id: p.id,
      name: p.full_name,
      email: p.email,
      phone: (p.phone as string) ?? "",
      role: p.role,
      locationId: locCode.get(p.location_id as number),
      active: p.is_active,
      lastSeen: "",
    })),
  );

  // facilities in this user's view that have not entered usage today
  const entered = new Set(usageToday.map((u) => locCode.get(u.from_location_id as number)));
  replace<string>(
    facilitiesMissingUsage,
    locs.filter((l) => l.level === "FACILITY" && l.is_active && !entered.has(String(l.id))).map((l) => String(l.id)),
  );

  // daily totals per place, antigen and movement, for the dashboard's comparisons
  const flowMap = new Map<string, Flow>();
  for (const r of ledger) {
    const itemId = batchItem.get(String(r.batch_id));
    const locId = locCode.get(r.location_id as number);
    if (!itemId || !locId) continue;
    const day = String(r.tran_date);
    const key = `${day}|${locId}|${itemId}|${r.movement}`;
    const f = flowMap.get(key) ?? { day, period: String(r.period), locId, itemId, movement: r.movement as Flow["movement"], qty: 0, net: 0 };
    f.net += r.qty as number;
    flowMap.set(key, f);
  }
  replace<Flow>(flows, [...flowMap.values()].map((f) => ({ ...f, qty: Math.abs(f.net) })));

  // received and used at the user's own store only, last 12 months (dashboard compares periods)
  const byMonth = new Map(months.map((m) => [m, { received: 0, used: 0 }]));
  for (const r of ledger) {
    if (r.location_id !== me.locationId) continue;
    const slot = byMonth.get(r.period as string);
    if (!slot) continue;
    const q = Math.abs(r.qty as number);
    if (r.movement === "USED") slot.used += q;
    else if (r.movement === "RECEIVED" || r.movement === "TRANSFER_IN") slot.received += q;
  }
  replace(
    trend,
    months.map((m) => ({ period: m, month: MONTHS[Number(m.slice(5)) - 1], ...byMonth.get(m)! })),
  );

  // audit log: RLS returns rows to administrators only
  const auditRows = await rows(sb.from("audit_log").select("at, user_id, action, record_id, new").order("at", { ascending: false }).limit(500));
  const locName = new Map<string, string>(locs.map((l) => [String(l.id), l.name as string]));
  const itemName = new Map<string, string>(its.map((i) => [String(i.id), i.name as string]));
  const emailOf = new Map<string, string>(profs.map((p) => [p.id as string, p.email as string]));
  const readable = (action: string, key: string, v: unknown): string => {
    if (v === null || v === undefined || v === "") return "—";
    const s = typeof v === "object" ? JSON.stringify(v) : String(v);
    if (key === "item_id" || (key === "parent_id" && action.startsWith("item."))) return itemName.get(s) ?? s;
    if (/(^|_)(location|parent|store)_id$/.test(key)) return locName.get(s) ?? s;
    if (/(^|_)(user|by)_id$|_by$/.test(key)) return nameOf.get(s) ?? s;
    return s;
  };
  replace(
    audit,
    auditRows.map((a) => {
      const action = a.action as string;
      const target = a.record_id == null ? "" : String(a.record_id);
      const obj = a.new && typeof a.new === "object" && !Array.isArray(a.new) ? (a.new as Record<string, unknown>) : {};
      const fields = Object.entries(obj).map(([k, v]) => ({ key: k.replace(/_id$/, ""), value: readable(action, k, v) }));
      const targetLabel =
        action.startsWith("user.") ? (nameOf.get(target) ?? emailOf.get(target) ?? target)
        : action.startsWith("location.") ? (locName.get(target) ?? target)
        : action.startsWith("item.") ? (itemName.get(target) ?? target)
        : target;
      return {
        at: a.at as string,
        userId: (a.user_id as string) ?? "",
        user: nameOf.get(a.user_id as string) ?? "—",
        action,
        target,
        targetLabel,
        fields,
        detail: fields.map((f) => `${f.key}: ${f.value}`).join(", "),
      };
    }),
  );

  replace(
    periods,
    pers.map((p) => ({
      period: p.period,
      status: p.status,
      closedBy: p.closed_by ? (nameOf.get(p.closed_by as string) ?? "") : undefined,
      closedAt: (p.closed_at as string) ?? undefined,
    })),
  );
}

/** "INSUFFICIENT_STOCK" etc. from a Postgres error raised by app.err() */
export function rpcErrorCode(error: { message?: string } | null | undefined) {
  return error?.message && /^[A-Z_]+$/.test(error.message) ? error.message : "UNKNOWN";
}
