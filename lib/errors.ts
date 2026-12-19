import { rpcErrorCode } from "./live";
import { batchById, itemById } from "./model";
import { num } from "./format";

type T = (key: string, vars?: Record<string, string | number>) => string;
type DbError = { message?: string; code?: string; details?: string | null } | null | undefined;

/** Postgres / PostgREST error codes that are not raised by app.err, mapped to our own codes */
const PG_CODES: Record<string, string> = {
  "23505": "DUPLICATE",
  "23503": "INVALID_REFERENCE",
  "23502": "REQUIRED_MISSING",
  "23514": "CHECK_FAILED",
  "22P02": "INVALID_INPUT",
  "22007": "INVALID_INPUT",
  "22008": "INVALID_INPUT",
  "22003": "NUMBER_TOO_BIG",
  "42501": "FORBIDDEN",
  PGRST301: "UNAUTHENTICATED",
  PGRST303: "UNAUTHENTICATED",
};

/** The error code to show: app.err() codes first, then known Postgres codes, then a lost connection. */
export function errorCode(error: DbError): string {
  const own = rpcErrorCode(error);
  if (own !== "UNKNOWN") return own;
  // place names are unique (migration 20261217000020): say which rule was broken, not just "already exists"
  if (error?.code === "23505" && /locations_name_key/.test(`${error.message ?? ""} ${error.details ?? ""}`)) return "PLACE_NAME_TAKEN";
  if (error?.code && PG_CODES[error.code]) return PG_CODES[error.code];
  if (/failed to fetch|networkerror|network request failed|load failed/i.test(error?.message ?? "")) return "NETWORK";
  return "UNKNOWN";
}

/** INSUFFICIENT_STOCK carries what was short in its detail: name the item and the numbers */
function stockDetail(t: T, details: string | null | undefined): string | null {
  if (!details) return null;
  try {
    const d = JSON.parse(details) as { item_id?: number; batch_id?: number; short?: number; available?: number; requested?: number };
    if (d.item_id != null && d.short != null) {
      return t("err.INSUFFICIENT_STOCK_ITEM", { item: itemById(String(d.item_id)).name, n: num(d.short) });
    }
    if (d.batch_id != null && d.available != null && d.requested != null) {
      const b = batchById(String(d.batch_id));
      return t("err.INSUFFICIENT_STOCK_LOT", { lot: b.lot, item: b.itemId ? itemById(b.itemId).name : "", have: num(d.available), want: num(d.requested) });
    }
  } catch {
    // detail is not JSON: fall back to the plain message
  }
  return null;
}

/** Turns a database error code (raised by app.err) into a sentence in the current language. */
export function errText(t: T, error: DbError) {
  const code = errorCode(error);
  if (code === "INSUFFICIENT_STOCK") {
    const detail = stockDetail(t, error?.details);
    if (detail) return detail;
  }
  const key = `err.${code}`;
  const text = t(key);
  if (text !== key) return text;
  // an unexpected error is logged for whoever is debugging; the user still gets a sentence
  if (error) console.error("Unmapped server error", error);
  return t("err.UNKNOWN");
}

/** For a thrown exception (network down, unknown id in a stale draft): same sentence as a returned error */
export function thrownText(t: T, e: unknown) {
  if (e instanceof Error && /^Unknown (item|location)/.test(e.message)) return t("val.unknownItem");
  return errText(t, { message: e instanceof Error ? e.message : String(e) });
}
