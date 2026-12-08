import { itemById } from "./model";

const nf = new Intl.NumberFormat("en-US");
export const num = (n: number) => nf.format(n);

export const toVials = (itemId: string, doses: number) => doses / itemById(itemId).packSize;

/** "1,000 doses" + "50 vials" pair for display */
export function qty(itemId: string, doses: number) {
  const it = itemById(itemId);
  const packs = doses / it.packSize;
  return {
    main: num(doses),
    mainUnit: it.baseUnit === "dose" ? "doses" : "pcs",
    packs: Number.isInteger(packs) ? num(packs) : packs.toFixed(1),
    packUnit: it.packUnit === "vial" ? "vials" : it.packUnit === "box" ? "boxes" : "pcs",
  };
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function date(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${d} ${months[m - 1]} ${y}`;
}
/** Database timestamps carry a time zone; show them in Mogadishu time. Plain local strings pass through. */
export function dateTime(iso: string) {
  const local = /([zZ]|[+-]\d\d:?\d\d)$/.test(iso)
    ? new Date(iso).toLocaleString("sv-SE", { timeZone: "Africa/Mogadishu" }).replace(" ", "T")
    : iso;
  return `${date(local)}, ${local.slice(11, 16)}`;
}
export function monthLabel(period: string) {
  const [y, m] = period.split("-").map(Number);
  return `${months[m - 1]} ${y}`;
}
