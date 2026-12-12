// Figures the dashboard compares: per antigen, per month and per place, built from the loaded ledger (flows)
// and current balances. Everything is in doses.
import {
  antigens, balances, batchById, childrenOf, daysUntil, descendantsOf, facilitiesMissingUsage, flows, itemById,
  type Flow, type Location,
} from "./model";

export type Metric = "used" | "received" | "wasted" | "onHand";
export type Span = { from: string; to: string };

/**
 * does this ledger row count for the metric?
 * received = stock that came in from outside the place: RECEIVED anywhere in it, or a transfer into the place's own store
 * (transfers between stores inside the place would otherwise count twice)
 */
export function counts(f: Flow, metric: Metric, rootId: string) {
  if (metric === "used") return f.movement === "USED";
  if (metric === "wasted") return f.movement === "OPEN_VIAL_WASTE" || f.movement === "WASTAGE";
  if (metric === "received") return f.movement === "RECEIVED" || ((f.movement === "TRANSFER_IN" || f.movement === "REDIST_IN") && f.locId === rootId);
  return false;
}

/** sum of a movement metric over stores, optionally for one item, within a span of days or a set of months */
export function flowTotal(o: { stores: Set<string>; rootId: string; metric: Metric; itemId?: string; span?: Span; months?: Set<string> }) {
  let s = 0;
  for (const f of flows) {
    if (!o.stores.has(f.locId) || (o.itemId && f.itemId !== o.itemId)) continue;
    if (o.span && (f.day < o.span.from || f.day > o.span.to)) continue;
    if (o.months && !o.months.has(f.period)) continue;
    if (counts(f, o.metric, o.rootId)) s += f.qty;
  }
  return s;
}

/** one item's total per day over a span: day ("YYYY-MM-DD") → qty */
export function dailyTotals(o: { stores: Set<string>; rootId: string; metric: Metric; itemId: string; span: Span }) {
  const m = new Map<string, number>();
  for (const f of flows) {
    if (f.itemId !== o.itemId || !o.stores.has(f.locId) || f.day < o.span.from || f.day > o.span.to) continue;
    if (counts(f, o.metric, o.rootId)) m.set(f.day, (m.get(f.day) ?? 0) + f.qty);
  }
  return m;
}

/** one item's signed stock change per day over a span (every movement in minus out): day → doses */
export function dailyNet(o: { stores: Set<string>; itemId: string; span: Span }) {
  const m = new Map<string, number>();
  for (const f of flows) {
    if (f.itemId !== o.itemId || !o.stores.has(f.locId) || f.day < o.span.from || f.day > o.span.to) continue;
    m.set(f.day, (m.get(f.day) ?? 0) + f.net);
  }
  return m;
}

/** usable doses of one item that expire within the given number of days */
export function expiringSoon(stores: Set<string>, itemId: string, within = 60) {
  let s = 0;
  for (const b of balances) {
    if (!stores.has(b.storeId) || b.doses <= 0) continue;
    const bt = batchById(b.batchId);
    if (bt.itemId !== itemId) continue;
    const d = daysUntil(bt.expiry);
    if (d > 0 && d <= within) s += b.doses;
  }
  return s;
}

/** usable doses now (not expired) */
export function onHand(stores: Set<string>, itemId?: string) {
  let s = 0;
  for (const b of balances) {
    if (!stores.has(b.storeId) || b.doses <= 0) continue;
    const bt = batchById(b.batchId);
    if (itemId ? bt.itemId !== itemId : itemById(bt.itemId).type !== "ANTIGEN") continue;
    if (daysUntil(bt.expiry) <= 0) continue;
    s += b.doses;
  }
  return s;
}

/** a place and every store under it, limited to what the user can see */
export function storesOf(loc: Location, scope: Set<string>) {
  return new Set([loc.id, ...descendantsOf(loc.id).map((l) => l.id)].filter((id) => scope.has(id)));
}

/** rows to compare: the place's own store first, then each place directly under it */
export function placesUnder(root: Location, scope: Set<string>) {
  const own = { loc: root, own: true, stores: new Set([root.id]) };
  const kids = childrenOf(root.id)
    .filter((c) => c.active && scope.has(c.id))
    .map((c) => ({ loc: c, own: false, stores: storesOf(c, scope) }));
  return [own, ...kids];
}

/** one antigen at one place; doses of different antigens are never added together */
export type PlaceItem = { itemId: string; onHand: number; expiring: number; used: number; usedBefore: number };

export type PlaceRow = {
  loc: Location; own: boolean;
  /** one entry per antigen, in catalogue order */
  items: PlaceItem[];
  /** antigens at zero */
  out: number;
  /** antigens with doses expiring within 60 days */
  expiring: number;
  notReported: number;
};

/** the health of one place, per antigen: stock now, doses close to expiry, use in the range; plus missing usage today */
export function placeRow(p: { loc: Location; own: boolean; stores: Set<string> }, span: Span, prev: Span): PlaceRow {
  const byItem = new Map<string, PlaceItem>(
    antigens.map((a) => [
      a.id,
      {
        itemId: a.id,
        onHand: 0,
        expiring: 0,
        used: flowTotal({ stores: p.stores, rootId: p.loc.id, metric: "used", itemId: a.id, span }),
        usedBefore: flowTotal({ stores: p.stores, rootId: p.loc.id, metric: "used", itemId: a.id, span: prev }),
      },
    ]),
  );
  for (const b of balances) {
    if (!p.stores.has(b.storeId) || b.doses <= 0) continue;
    const bt = batchById(b.batchId);
    const it = byItem.get(bt.itemId);
    if (!it) continue;
    const d = daysUntil(bt.expiry);
    if (d <= 0) continue;
    it.onHand += b.doses;
    if (d <= 60) it.expiring += b.doses;
  }
  const items = [...byItem.values()];
  const missing = new Set(facilitiesMissingUsage);
  return {
    loc: p.loc,
    own: p.own,
    items,
    out: items.filter((i) => i.onHand === 0).length,
    expiring: items.filter((i) => i.expiring > 0).length,
    notReported: [...p.stores].filter((id) => missing.has(id)).length,
  };
}
