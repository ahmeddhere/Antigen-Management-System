"use client";
import { createContext, useCallback, useContext, useEffect } from "react";
import { useStored } from "./store";
import { en } from "./messages/en";
import { so } from "./messages/so";

export type Lang = "en" | "so";
type Dict = Record<string, string>;
const dicts: Record<Lang, Dict> = { en, so };

type Ctx = { lang: Lang; setLang: (l: Lang) => void; t: (key: string, vars?: Record<string, string | number>) => string };
const I18n = createContext<Ctx | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [stored, , write] = useStored("epi.lang");
  const lang: Lang = stored === "so" ? "so" : "en";
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const setLang = useCallback((l: Lang) => write(l), [write]);
  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => {
      let s = dicts[lang][key] ?? en[key] ?? key;
      if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
      return s;
    },
    [lang],
  );
  return <I18n.Provider value={{ lang, setLang, t }}>{children}</I18n.Provider>;
}

export function useT() {
  const c = useContext(I18n);
  if (!c) throw new Error("useT outside I18nProvider");
  return c;
}
