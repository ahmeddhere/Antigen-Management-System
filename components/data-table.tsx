"use client";
// Shared pieces for every data table: the Actions column, its icon buttons and the
// "Showing [n] out of N" footer with numbered pages (design ref 1).
import { useState, type ReactNode } from "react";
import { useT } from "@/lib/i18n";
import { num } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Settings2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableHead } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** Visible "Actions" header. Render it only when the row actions below are allowed for this user. */
export function ActionsHead({ icons = 2, className }: { icons?: number; className?: string }) {
  const { t } = useT();
  // sits at the right edge, only as wide as its buttons (or the label), so the data columns share the rest evenly
  return <TableHead className={cn("text-right", icons > 2 ? "lg:w-36" : "lg:w-28", className)}>{t("col.actions")}</TableHead>;
}

/** Icon buttons in one line at the right edge: they never wrap, so the column keeps its width on small screens. */
export function RowActions({ children }: { children: ReactNode }) {
  return <div className="flex flex-nowrap items-center justify-end gap-1">{children}</div>;
}

export function RowAction({ label, danger, onClick, children }: { label: string; danger?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          onClick={onClick}
          className={cn("text-muted-foreground hover:text-foreground", danger && "hover:bg-destructive/10 hover:text-destructive")}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/* ---------------- Filters ---------------- */

export type FilterOption = { value: string; label: string; n?: number };
export type FilterGroup = { id: string; label: string; options: FilterOption[] };
/** Chosen values per group. An empty or missing group lets every row through. */
export type Filters = Record<string, string[]>;

/** Filter state for one table, plus a test for a row's value in a group. */
export function useFilters() {
  const [filters, setFilters] = useState<Filters>({});
  const pass = (group: string, value: string | string[]) => {
    const want = filters[group];
    if (!want?.length) return true;
    return Array.isArray(value) ? value.some((v) => want.includes(v)) : want.includes(value);
  };
  return { filters, setFilters, pass };
}

/** "Filters" button in a table toolbar: a popover of checkbox groups, with the count of chosen values. */
export function FilterMenu({ groups, value, onChange, className }: { groups: FilterGroup[]; value: Filters; onChange: (f: Filters) => void; className?: string }) {
  const { t } = useT();
  const shown = groups.filter((g) => g.options.length > 0);
  const active = shown.reduce((s, g) => s + (value[g.id]?.length ?? 0), 0);
  const toggle = (group: string, v: string) => {
    const cur = value[group] ?? [];
    onChange({ ...value, [group]: cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v] });
  };
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className={cn("h-9 rounded-full px-3.5", active > 0 && "border-primary/40", className)}>
          <Settings2 aria-hidden />
          {t("table.filters")}
          {active > 0 && <span className="grid min-w-5 place-items-center rounded-full bg-primary px-1 text-[11px] font-medium text-primary-foreground tabular">{active}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-0">
        <div className="max-h-[60vh] space-y-4 overflow-y-auto p-4">
          {shown.length === 0 && <p className="text-sm text-muted-foreground">{t("table.noFilters")}</p>}
          {shown.map((g) => (
            <fieldset key={g.id} className="space-y-2">
              <legend className="mb-2 text-xs font-medium text-muted-foreground">{g.label}</legend>
              {g.options.map((o) => {
                const id = `f-${g.id}-${o.value}`;
                return (
                  <label key={o.value} htmlFor={id} className="flex cursor-pointer items-center gap-2.5 text-sm">
                    <Checkbox id={id} checked={value[g.id]?.includes(o.value) ?? false} onCheckedChange={() => toggle(g.id, o.value)} />
                    <span className="min-w-0 flex-1 truncate">{o.label}</span>
                    {o.n !== undefined && <span className="text-xs text-muted-foreground tabular">{num(o.n)}</span>}
                  </label>
                );
              })}
            </fieldset>
          ))}
        </div>
        {active > 0 && (
          <div className="border-t p-2">
            <Button variant="ghost" size="sm" className="w-full" onClick={() => onChange({})}>
              <X aria-hidden />
              {t("table.clearFilters")}
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** Builds a group's options from rows, with how many rows hold each value. Values no row holds are left out. */
export function optionsOf<T>(rows: T[], valueOf: (r: T) => string, labelOf: (v: string) => string, order?: string[]): FilterOption[] {
  const counts = new Map<string, number>();
  rows.forEach((r) => counts.set(valueOf(r), (counts.get(valueOf(r)) ?? 0) + 1));
  const keys = order ? order.filter((k) => counts.has(k)) : [...counts.keys()].sort((a, b) => labelOf(a).localeCompare(labelOf(b)));
  return keys.map((v) => ({ value: v, label: labelOf(v), n: counts.get(v) }));
}

const SIZES = [5, 10, 20, 50];

export type Pager = { page: number; pages: number; size: number; total: number; setPage: (p: number) => void; setSize: (n: number) => void };

/**
 * Cuts `rows` to the current page. Goes back to page 1 when `resetKey` changes; by default that is the
 * row count (search, filter). Tree tables pass their search text instead, so opening a branch keeps the page.
 */
export function usePager<T>(rows: T[], initial = 10, resetKey: unknown = rows.length): { rows: T[]; pager: Pager } {
  const [size, setSizeState] = useState(initial);
  const [page, setPage] = useState(1);
  const total = rows.length;
  const [seen, setSeen] = useState(resetKey);
  if (!Object.is(seen, resetKey)) {
    setSeen(resetKey);
    setPage(1);
  }
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(page, pages);
  const start = (current - 1) * size;
  return {
    rows: rows.slice(start, start + size),
    pager: {
      page: current,
      pages,
      size,
      total,
      setPage,
      setSize: (n) => {
        setSizeState(n);
        setPage(1);
      },
    },
  };
}

/** Render-prop form of usePager, for screens that return early before their rows exist. */
export function Paged<T>({ rows, initial, resetKey, children }: { rows: T[]; initial?: number; resetKey?: unknown; children: (rows: T[]) => ReactNode }) {
  const { rows: page, pager } = usePager(rows, initial, resetKey ?? rows.length);
  return (
    <>
      {children(page)}
      <TablePager pager={pager} />
    </>
  );
}

function pageList(p: number, n: number): (number | "gap")[] {
  if (n <= 7) return Array.from({ length: n }, (_, i) => i + 1);
  if (p <= 3) return [1, 2, 3, 4, "gap", n];
  if (p >= n - 2) return [1, "gap", n - 3, n - 2, n - 1, n];
  return [1, "gap", p - 1, p, p + 1, "gap", n];
}

/** Footer under a table. Hidden while everything fits on the smallest page. */
export function TablePager({ pager, className }: { pager: Pager; className?: string }) {
  const { t } = useT();
  const { page, pages, size, total, setPage, setSize } = pager;
  if (total <= SIZES[0]) return null;
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-3 px-4 pt-1 pb-4 sm:px-5", className)}>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>{t("table.showing")}</span>
        <Select value={String(size)} onValueChange={(v) => setSize(Number(v))}>
          <SelectTrigger
            size="sm"
            aria-label={t("table.rows")}
            className="h-7 w-auto gap-1 rounded-md border-transparent bg-table-head px-2 text-xs font-medium text-foreground shadow-none dark:bg-table-head"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SIZES.map((s) => <SelectItem key={s} value={String(s)}>{s}</SelectItem>)}
          </SelectContent>
        </Select>
        <span className="tabular">{t("table.outOf", { total: num(total) })}</span>
      </div>
      {pages > 1 && (
        <nav aria-label={t("table.page", { n: page, of: pages })} className="flex items-center gap-1.5">
          {pageList(page, pages).map((p, i) =>
            p === "gap" ? (
              <span key={`gap${i}`} className="w-5 text-center text-xs text-muted-foreground" aria-hidden>…</span>
            ) : (
              <button
                key={p}
                type="button"
                onClick={() => setPage(p)}
                aria-current={p === page ? "page" : undefined}
                aria-label={t("table.page", { n: p, of: pages })}
                className={cn(
                  "grid size-8 place-items-center rounded-md text-xs font-medium tabular transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  p === page ? "bg-primary text-primary-foreground" : "bg-table-head text-foreground hover:bg-muted-foreground/15",
                )}
              >
                {p}
              </button>
            ),
          )}
        </nav>
      )}
    </div>
  );
}
