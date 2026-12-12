// Date-range helpers for the dashboard. Dates are plain "YYYY-MM-DD" strings in Mogadishu time.
import { TODAY } from "./model";

type Known = "today" | "week" | "7d" | "month" | "30d" | "lastMonth" | "3m" | "6m";
/** the quick picks the picker offers */
export const PRESETS: readonly Known[] = ["week", "3m", "6m"];
export type PresetId = Known | "custom";
export type DateRange = { from: string; to: string; preset: PresetId };

const DAY = 86_400_000;
export const toMs = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
export const toISO = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => toISO(toMs(iso) + n * DAY);
export const daysIn = (r: { from: string; to: string }) => Math.round((toMs(r.to) - toMs(r.from)) / DAY) + 1;
/** Monday = 0 ... Sunday = 6 */
export const weekday = (iso: string) => (new Date(toMs(iso)).getUTCDay() + 6) % 7;

/** "YYYY-MM" shifted by n months */
export function addMonths(ym: string, n: number) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
export const lastDayOf = (ym: string) => addDays(`${addMonths(ym, 1)}-01`, -1);

export function presetRange(id: Exclude<PresetId, "custom">, today = TODAY): DateRange {
  const ym = today.slice(0, 7);
  const r = (from: string, to = today): DateRange => ({ from, to, preset: id });
  switch (id) {
    case "today": return r(today);
    case "week": return r(addDays(today, -weekday(today)));
    case "7d": return r(addDays(today, -6));
    case "month": return r(`${ym}-01`);
    case "30d": return r(addDays(today, -29));
    case "lastMonth": { const p = addMonths(ym, -1); return r(`${p}-01`, lastDayOf(p)); }
    case "3m": return r(`${addMonths(ym, -2)}-01`);
    case "6m": return r(`${addMonths(ym, -5)}-01`);
  }
}

/** the current month so far: the 1st to today. The dashboard always shows this. */
export const thisMonth = (today = TODAY): DateRange => presetRange("month", today);

/** the same days of last month: the 1st to the same day number, cut at that month's end */
export function sameDaysLastMonth(r: { from: string; to: string }) {
  const p = addMonths(r.from.slice(0, 7), -1);
  const end = lastDayOf(p);
  const to = `${p}-${r.to.slice(8, 10)}`;
  return { from: `${p}-01`, to: to > end ? end : to };
}

/** every day of a range, in order */
export function daysOf(r: { from: string; to: string }) {
  const out: string[] = [];
  for (let d = r.from; d <= r.to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** the period of the same length right before r */
export function previousRange(r: { from: string; to: string }) {
  const to = addDays(r.from, -1);
  return { from: addDays(to, -(daysIn(r) - 1)), to };
}

/** "YYYY-MM" of every month the range touches */
export function monthsOf(r: { from: string; to: string }) {
  const out: string[] = [];
  for (let m = r.from.slice(0, 7); m <= r.to.slice(0, 7); m = addMonths(m, 1)) out.push(m);
  return out;
}

/** a database timestamp as its Mogadishu calendar day */
export function localDay(ts: string) {
  if (!ts) return "";
  return /([zZ]|[+-]\d\d:?\d\d)$/.test(ts)
    ? new Date(ts).toLocaleDateString("en-CA", { timeZone: "Africa/Mogadishu" })
    : ts.slice(0, 10);
}

export const within = (day: string, r: { from: string; to: string }) => !!day && day >= r.from && day <= r.to;

/** % change, null when there is nothing to compare with */
export function delta(now: number, before: number) {
  if (before === 0) return now === 0 ? 0 : null;
  return ((now - before) / before) * 100;
}

/** stored value → range; presets are recomputed so "Last 30 days" stays current */
export function parseRange(raw: string | null, fallback: Exclude<PresetId, "custom"> = "week"): DateRange {
  try {
    const v = raw ? (JSON.parse(raw) as Partial<DateRange>) : null;
    if (v?.preset && v.preset !== "custom" && (PRESETS as readonly string[]).includes(v.preset)) return presetRange(v.preset);
    if (v?.preset === "custom" && v.from && v.to && v.from <= v.to && v.to <= TODAY) return { from: v.from, to: v.to, preset: "custom" };
  } catch {
    /* bad JSON: use the default */
  }
  return presetRange(fallback);
}

/** which preset a hand-picked range matches, else custom */
export function matchPreset(from: string, to: string): PresetId {
  return PRESETS.find((p) => { const r = presetRange(p); return r.from === from && r.to === to; }) ?? "custom";
}
