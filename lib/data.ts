// Data layer. Screens read only from here, so swapping mock data for Supabase
// (views + RPC) later does not touch any screen.
import {
  balances, batchById, batches, childrenOf, daysUntil, descendantsOf, discrepancies, facilitiesMissingUsage,
  itemById, items, locById, requests, transfers, type Location,
} from "./model";

export type Lot = { storeId: string; batchId: string; itemId: string; lot: string; expiry: string; doses: number };

const itemOrder = (id: string) => items.findIndex((i) => i.id === id);

export function lotsOf(storeId: string): Lot[] {
  return balances
    .filter((b) => b.storeId === storeId && b.doses > 0)
    .map((b) => {
      const bt = batchById(b.batchId);
      return { storeId, batchId: b.batchId, itemId: bt.itemId, lot: bt.lot, expiry: bt.expiry, doses: b.doses };
    })
    .sort((a, b) => itemOrder(a.itemId) - itemOrder(b.itemId) || a.expiry.localeCompare(b.expiry));
}

/** FEFO: first-expiry lot with stock, not expired */
export function fefoLot(storeId: string, itemId: string) {
  return lotsOf(storeId).find((l) => l.itemId === itemId && daysUntil(l.expiry) > 0);
}

export function totalsByItem(storeIds: string[]) {
  const map = new Map<string, number>();
  for (const b of balances) {
    if (!storeIds.includes(b.storeId)) continue;
    const itemId = batchById(b.batchId).itemId;
    map.set(itemId, (map.get(itemId) ?? 0) + b.doses);
  }
  return items.map((it) => ({ item: it, doses: map.get(it.id) ?? 0 }));
}

export function nearestExpiry(storeIds: string[], itemId: string) {
  const ids = batches.filter((b) => b.itemId === itemId).map((b) => b.id);
  const live = balances.filter((b) => storeIds.includes(b.storeId) && ids.includes(b.batchId) && b.doses > 0);
  return live.map((b) => batchById(b.batchId).expiry).sort()[0];
}

export const incomingFor = (locId: string) => transfers.filter((t) => t.toId === locId && t.status === "DISPATCHED");
export const outgoingFrom = (locId: string) => transfers.filter((t) => t.fromId === locId);
export const transfersInScope = (scope: string[]) =>
  transfers.filter((t) => scope.includes(t.fromId) || scope.includes(t.toId));
export const inTransit = (scope: string[]) => transfersInScope(scope).filter((t) => t.status === "DISPATCHED");

export const requestsToApprove = (locId: string) =>
  requests.filter((r) => r.toId === locId && r.status === "PENDING");
export const myRequests = (locId: string) => requests.filter((r) => r.fromId === locId);
export const requestsInScope = (scope: string[]) => requests.filter((r) => scope.includes(r.fromId) || scope.includes(r.toId));

export const discrepanciesInScope = (scope: string[]) =>
  discrepancies.filter((d) => scope.includes(d.fromId) || scope.includes(d.toId));

/** Direct children that can receive a transfer from this location */
export function sendTargets(loc: Location) {
  return childrenOf(loc.id).filter((c) => c.active);
}

export type Alert = {
  tone: "red" | "amber" | "cold";
  kind: "stockout" | "expiry" | "discrepancy" | "missing" | "transit" | "request";
  title: string;
  vars?: Record<string, string | number>;
  href: string;
};

export function alertsFor(loc: Location, scope: string[]): Alert[] {
  const out: Alert[] = [];
  const stores = loc.level === "FACILITY" ? [loc.id] : scope;
  for (const sid of stores) {
    const l = locById(sid);
    if (!l.active) continue;
    for (const b of balances.filter((x) => x.storeId === sid)) {
      const bt = batchById(b.batchId);
      const it = itemById(bt.itemId);
      if (it.type !== "ANTIGEN") continue;
      const d = daysUntil(bt.expiry);
      if (b.doses > 0 && d <= 60 && (sid === loc.id || l.level === "DCC")) {
        out.push({ tone: d <= 7 ? "red" : "amber", kind: "expiry", title: "alert.expiry", vars: { item: it.name, lot: bt.lot, place: l.name, n: d, doses: b.doses }, href: "/stock" });
      }
    }
  }
  for (const sid of stores) {
    const l = locById(sid);
    if (!l.active) continue;
    for (const it of items.filter((i) => i.type === "ANTIGEN")) {
      const sum = balances.filter((b) => b.storeId === sid && batchById(b.batchId).itemId === it.id).reduce((s, b) => s + b.doses, 0);
      if (sum === 0) out.push({ tone: "red", kind: "stockout", title: "alert.stockout", vars: { item: it.name, place: l.name }, href: "/stock" });
    }
  }
  for (const d of discrepanciesInScope(scope).filter((x) => x.resolution === "PENDING")) {
    out.push({ tone: "amber", kind: "discrepancy", title: "alert.discrepancy", vars: { ref: d.transferRef, n: d.sentVials - d.receivedVials, item: itemById(d.itemId).name }, href: "/transfers?tab=discrepancies" });
  }
  const missing = facilitiesMissingUsage.filter((id) => scope.includes(id) && id !== loc.id);
  if (missing.length && loc.level !== "FACILITY") {
    out.push({ tone: "amber", kind: "missing", title: "alert.missing", vars: { n: missing.length }, href: "/usage" });
  }
  const order = { red: 0, amber: 1, cold: 2 };
  return out.sort((a, b) => order[a.tone] - order[b.tone]).slice(0, 8);
}

export function placesUnder(locId: string) {
  return descendantsOf(locId);
}
