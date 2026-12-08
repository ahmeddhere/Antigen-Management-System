import { rpcErrorCode } from "./live";

type T = (key: string, vars?: Record<string, string | number>) => string;

/** Turns a database error code (raised by app.err) into a sentence in the current language. */
export function errText(t: T, error: { message?: string } | null | undefined) {
  const code = rpcErrorCode(error);
  const key = `err.${code}`;
  const text = t(key);
  return text === key ? t("err.UNKNOWN") : text;
}
