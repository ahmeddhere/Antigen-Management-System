// In-memory collections the screens read. They start EMPTY and are filled only from Supabase by
// lib/live.ts (loadLive) after sign-in. No sample data lives in the frontend.
// Every quantity is in DOSES (base unit). Vials = doses / packSize.

export type Level = "REGION" | "DCC" | "FACILITY";
export type Role = "ADMIN" | "REGION" | "DCC" | "FACILITY";

export type Location = {
  id: string;
  name: string;
  level: Level;
  parentId: string | null;
  facilityType?: "HF" | "HOSPITAL";
  ownership?: "GOVERNMENT" | "PRIVATE";
  active: boolean;
};

type Tr = (key: string) => string;
// One label for a place's kind: "Government Hospital", "Private Hospital", "DCC", "Region"...
export function placeKind(t: Tr, loc: Pick<Location, "level" | "facilityType" | "ownership">) {
  const kind = loc.facilityType ?? loc.level;
  return loc.ownership ? t(`kind.${kind}.${loc.ownership}`) : t(`level.${kind}`);
}
// A facility user's role reads as its place kind, so Users and Places say the same thing.
export function roleLabel(t: Tr, role: Role, loc?: Location | null) {
  return role === "FACILITY" && loc?.facilityType ? placeKind(t, loc) : t(`role.${role}`);
}

export type ItemType = "ANTIGEN" | "DILUENT" | "ACCESSORY";
export type Item = {
  id: string;
  name: string;
  type: ItemType;
  parentId?: string;
  baseUnit: string;
  packUnit: string;
  packSize: number;
};

/** a supply that goes with an antigen: qty in the supply's base unit, per dose given or per vial opened */
export type SupplyRule = { antigenId: string; itemId: string; qty: number; per: "DOSE" | "VIAL" };

export type Batch = { id: string; itemId: string; lot: string; expiry: string };

export type Line = { itemId: string; batchId: string; vials: number; receivedVials?: number; /** database line id */ lineId?: number };

export type TransferStatus = "DISPATCHED" | "RECEIVED" | "RECEIVED_WITH_DISCREPANCY";
export type Transfer = {
  id: string;
  ref: string;
  kind: "TRANSFER" | "REDISTRIBUTION";
  fromId: string;
  toId: string;
  status: TransferStatus;
  dispatchedAt: string;
  receivedAt?: string;
  by: string;
  lines: Line[];
};

/** stock taken in from outside the system (UNICEF, MoH, ...) at one store; only what came in */
export type Receipt = {
  id: string;
  ref: string;
  locId: string;
  source: string;
  at: string;
  by: string;
  lines: { itemId: string; batchId: string; vials: number }[];
};

export type RequestStatus = "PENDING" | "APPROVED" | "PARTIALLY_APPROVED" | "REJECTED" | "DISPATCHED";
export type StockRequest = {
  id: string;
  ref: string;
  fromId: string; // child asking
  toId: string; // parent
  status: RequestStatus;
  requestedAt: string;
  by: string;
  note?: string;
  lines: { itemId: string; vials: number; approvedVials?: number }[];
};

export type Discrepancy = {
  id: string;
  transferRef: string;
  fromId: string;
  toId: string;
  itemId: string;
  lot: string;
  sentVials: number;
  receivedVials: number;
  reason: "MISSING" | "DAMAGED" | "WRONG_ITEM" | "OTHER";
  resolution: "PENDING" | "RETURNED_TO_SENDER" | "LOST" | "FOUND";
};

export type User = {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: Role;
  locationId: string;
  active: boolean;
  /** last sign-in from Supabase Auth (admin only), "" when unknown */
  lastSeen: string;
};

export type Balance = { storeId: string; batchId: string; doses: number };
export type Period = { period: string; status: "OPEN" | "CLOSED"; closedBy?: string; closedAt?: string };
export type AuditRow = {
  at: string;
  /** profile id of who did it ("" when unknown) */
  userId: string;
  user: string;
  action: string;
  /** raw record id */
  target: string;
  /** readable record: a person's name, a place's name, else the raw id */
  targetLabel: string;
  /** readable before/after fields; ids turned into names */
  fields: { key: string; value: string }[];
  detail: string;
};
/** one day's ledger total for a place, item and movement (qty always positive) */
export type Flow = {
  day: string; period: string; locId: string; itemId: string;
  movement: "RECEIVED" | "TRANSFER_IN" | "REDIST_IN" | "TRANSFER_OUT" | "REDIST_OUT" | "USED" | "OPEN_VIAL_WASTE" | "WASTAGE" | "ADJUSTMENT";
  /** size of the movement, always positive */
  qty: number;
  /** signed change to the store's stock: in is positive, out negative (an adjustment can be either) */
  net: number;
};
/** period is YYYY-MM, month is its short name */
export type TrendRow = { period: string; month: string; received: number; used: number };

// ---------- collections (filled by loadLive) ----------
export const locations: Location[] = [];
export const items: Item[] = [];
export const antigens: Item[] = [];
export const rules: SupplyRule[] = [];
export const batches: Batch[] = [];
export const balances: Balance[] = [];
export const transfers: Transfer[] = [];
export const receipts: Receipt[] = [];
export const requests: StockRequest[] = [];
export const discrepancies: Discrepancy[] = [];
export const users: User[] = [];
export const periods: Period[] = [];
export const audit: AuditRow[] = [];
export const trend: TrendRow[] = [];
/** last 12 months of ledger movements, by day, place and item */
export const flows: Flow[] = [];
/** facility codes in the user's view that have no usage entry today */
export const facilitiesMissingUsage: string[] = [];

// ---------- lookups ----------
const unknownLoc = (id: string): Location => ({ id, name: id, level: "FACILITY", parentId: null, active: false });
const unknownItem = (id: string): Item => ({ id, name: id, type: "ACCESSORY", baseUnit: "pcs", packUnit: "pcs", packSize: 1 });

export const locById = (id: string) => locations.find((l) => l.id === id) ?? unknownLoc(id);
export const childrenOf = (id: string) => locations.filter((l) => l.parentId === id);
export const descendantsOf = (id: string): Location[] =>
  childrenOf(id).flatMap((c) => [c, ...descendantsOf(c.id)]);
/** code of the single REGION location ("" before data is loaded) */
export const regionId = () => locations.find((l) => l.level === "REGION")?.id ?? "";

export const itemById = (id: string) => items.find((i) => i.id === id) ?? unknownItem(id);
/** first real antigen (else any item) — default pick for item selectors */
export const defaultItemId = () => antigens[0]?.id ?? items[0]?.id ?? "";
/** id if it is a loaded item, else the default */
export const knownItemId = (id: string | null | undefined) => (id && items.some((i) => i.id === id) ? id : defaultItemId());
/** A diluent tied to an antigen; it is never picked by hand, it comes with its antigen. */
export const isTiedDiluent = (it: Item) => it.type === "DILUENT" && !!it.parentId;

/**
 * What goes with some antigens: each antigen's diluent (one pack per vial) and its supply rules
 * (qty per dose or per vial). Returns, per item, the amount in its base unit, whole packs, and the
 * antigens it comes with. The screens show these as lines the user can still change.
 */
export function followTotals(list: { antigenId: string; vials: number; doses?: number }[]) {
  const out = new Map<string, { base: number; packs: number; from: string[] }>();
  const add = (itemId: string, base: number, from: string) => {
    if (base <= 0) return;
    const cur = out.get(itemId) ?? { base: 0, packs: 0, from: [] };
    cur.base += base;
    if (!cur.from.includes(from)) cur.from.push(from);
    out.set(itemId, cur);
  };
  for (const { antigenId, vials, doses = vials * itemById(antigenId).packSize } of list) {
    if (vials <= 0 && doses <= 0) continue;
    for (const d of items.filter((i) => isTiedDiluent(i) && i.parentId === antigenId)) add(d.id, vials * d.packSize, antigenId);
    for (const r of rules.filter((x) => x.antigenId === antigenId)) add(r.itemId, Math.ceil(r.qty * (r.per === "DOSE" ? doses : vials)), antigenId);
  }
  for (const [id, v] of out) v.packs = Math.ceil(v.base / itemById(id).packSize);
  return out;
}

export const batchById = (id: string) => batches.find((b) => b.id === id) ?? { id, itemId: "", lot: "—", expiry: "9999-12-31" };

/** Today in Mogadishu (YYYY-MM-DD), the same day the database uses (app.today()). */
export const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Mogadishu" }).format(new Date());

export const daysUntil = (iso: string) =>
  Math.round((Date.parse(iso) - Date.parse(TODAY)) / 86_400_000);

export const dosesOf = (storeIds: string[], itemId: string) =>
  balances
    .filter((b) => storeIds.includes(b.storeId) && batchById(b.batchId).itemId === itemId)
    .reduce((s, b) => s + b.doses, 0);
