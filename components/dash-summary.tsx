"use client";
// Summary panel for the current month: one card per item (never a total across items), a day-by-day supply-vs-use chart for one item and a stock coverage donut.
import { useEffect, useId, useRef, useState } from "react";
import { ArrowDownRight, ArrowLeftRight, ArrowUpRight, BarChart3, CalendarRange, ChartArea, ChartColumn, ChartLine, Syringe, type LucideIcon } from "lucide-react";
import { Area, Bar, CartesianGrid, ComposedChart, Line, ReferenceDot, ReferenceLine, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/lib/i18n";
import { antigens, flows, items, type Item, type Location } from "@/lib/model";
import { date, num } from "@/lib/format";
import { addDays, addMonths, daysIn, daysOf, delta, lastDayOf, sameDaysLastMonth } from "@/lib/range";
import { dailyNet, dailyTotals, expiringSoon, flowTotal, onHand, type Metric, type Span } from "@/lib/dash";
import { cn } from "@/lib/utils";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";

const tickK = (v: number) => (v >= 1000 ? `${Math.round(v / 100) / 10}k` : String(v));

/** eases a number to its new value; jumps when the user prefers less motion */
function useCountUp(target: number, ms = 800) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    const base = from.current;
    let raf = 0;
    const step = (now: number) => {
      const p = reduce ? 1 : Math.min(1, (now - start) / ms);
      const v = base + (target - base) * (1 - Math.pow(1 - p, 3));
      setShown(v);
      from.current = v;
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return shown;
}

/** change against the period before; `pts` shows percentage points instead of a relative % */
function Delta({ value, inverse = false, pts = false, onDark = false }: { value: number | null; inverse?: boolean; pts?: boolean; onDark?: boolean }) {
  if (value === null) return null;
  const up = value > 0.05;
  const down = value < -0.05;
  const good = inverse ? down : up;
  const bad = inverse ? up : down;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-0.5 rounded-full px-2 text-[11px] font-semibold tabular",
        onDark ? "bg-white text-sidebar" : good ? "bg-success-soft text-success" : bad ? "bg-destructive-soft text-destructive" : "bg-muted text-muted-foreground",
      )}
    >
      {(up || down) && <Icon className="size-3" aria-hidden />}
      {value > 0 ? "+" : ""}
      {value.toFixed(1)}
      {pts ? " pt" : "%"}
    </span>
  );
}

/** 12-month trend as a thin line with a soft fill; a flat baseline when nothing moved */
function Spark({ values, color }: { values: number[]; color: string }) {
  const w = 96;
  const h = 36;
  const top = Math.max(...values, 0);
  const pts = values.map((v, i) => [(i / Math.max(values.length - 1, 1)) * w, top > 0 ? h - 3 - (v / top) * (h - 6) : h - 3] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const id = `sp${useId().replace(/:/g, "")}`;
  const [lx, ly] = pts[pts.length - 1] ?? [w, h - 3];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-9 w-24 shrink-0 overflow-visible" aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={top > 0 ? 0.28 : 0} />
          <stop offset="100%" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={`${line} L${w},${h} L0,${h} Z`} fill={`url(#${id})`} />
      <path d={line} fill="none" stroke={color} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" strokeOpacity={top > 0 ? 1 : 0.35} strokeDasharray={top > 0 ? undefined : "3 3"} />
      {top > 0 && <circle cx={lx} cy={ly} r={2.5} fill={color} stroke="var(--card)" strokeWidth={1.5} />}
    </svg>
  );
}

/** coverage bands; idle = stock on hand but no use this month, so months left cannot be known */
const tones = ["out", "low", "ok", "over", "idle"] as const;
type Tone = (typeof tones)[number];
type Cover = { id: string; name: string; doses: number; months: number | null; tone: Tone };
type AntigenStat = Cover & { color: string; unitLabel: string; used: number; usedChange: number | null; received: number; wasted: number; rate: number; spark: number[] };

/**
 * one item on its own: stock on hand, how long it lasts, then its own flows this month.
 * Items are never added together — a BCG dose and a measles dose (or a syringe) are not the same thing.
 */
function AntigenCard({ s, coverText, selected, onSelect }: { s: AntigenStat; coverText: string; selected: boolean; onSelect: () => void }) {
  const { t } = useT();
  const shown = useCountUp(s.doses);
  const tone = toneColor[s.tone];
  const bar = s.tone === "out" ? 0 : s.months === null ? 100 : Math.max(4, Math.min(100, (s.months / 6) * 100));
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "group flex min-w-0 flex-col gap-4 rounded-2xl border bg-card p-5 text-left shadow-card outline-none transition-[border-color,box-shadow] duration-200",
        "hover:border-foreground/15 focus-visible:ring-2 focus-visible:ring-ring/50",
        selected && "border-brand/45 ring-1 ring-brand/25 hover:border-brand/45",
      )}
    >
      {/* name and coverage status */}
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-2">
          <span className="size-2.5 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden />
          <span className="truncate text-sm font-semibold tracking-tight">{s.name}</span>
        </span>
        <span
          className="inline-flex h-5 shrink-0 items-center rounded-full px-2 text-[11px] font-semibold whitespace-nowrap"
          style={{ color: tone, background: `color-mix(in oklch, ${tone} 15%, transparent)` }}
        >
          {t(`dash.cover.${s.tone}`)}
        </span>
      </div>

      {/* stock on hand with this month's daily use */}
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[28px] leading-none font-semibold tracking-tight tabular">{num(Math.round(shown))}</p>
          <p className="mt-1.5 truncate text-xs text-muted-foreground">{s.unitLabel}</p>
        </div>
        <Spark values={s.spark} color={s.color} />
      </div>

      {/* how long the stock lasts */}
      <div>
        <div className="flex items-baseline justify-between gap-2 text-xs">
          <span className="text-muted-foreground">{t("dash.coverLeft")}</span>
          <span className="font-medium tabular">{coverText}</span>
        </div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${bar}%`, background: tone }} />
        </div>
      </div>

      {/* this item's flows this month */}
      <dl className="grid grid-cols-3 divide-x border-t pt-3 text-xs">
        <div className="min-w-0 pr-2">
          <dt className="truncate text-muted-foreground">{t("metric.used")}</dt>
          <dd className="mt-1 flex flex-wrap items-center gap-1 font-semibold tabular">
            {num(s.used)}
            {!(s.used === 0 && !s.usedChange) && <Delta value={s.usedChange} />}
          </dd>
        </div>
        <div className="min-w-0 px-2">
          <dt className="truncate text-muted-foreground">{t("metric.received")}</dt>
          <dd className="mt-1 font-semibold tabular">{num(s.received)}</dd>
        </div>
        <div className="min-w-0 pl-2">
          <dt className="truncate text-muted-foreground">{t("metric.wasted")}</dt>
          <dd className="mt-1 font-semibold tabular">
            {num(s.wasted)}
            <span className="ml-1 font-normal text-muted-foreground">{s.rate.toFixed(1)}%</span>
          </dd>
        </div>
      </dl>
    </button>
  );
}

type View = "flow" | "antigens" | "yoy";
type Kind = "bar" | "line" | "area";
type Series = { key: string; label: string; color: string };
/** same colors as the Compare card, so an antigen keeps its color in both */
const palette = [
  "var(--chart-1)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "oklch(0.6 0.16 300)",
  "oklch(0.68 0.13 195)", "oklch(0.62 0.15 140)", "oklch(0.7 0.12 50)", "oklch(0.55 0.1 260)", "oklch(0.66 0.17 350)",
];
const kinds: { k: Kind; icon: LucideIcon }[] = [
  { k: "bar", icon: ChartColumn },
  { k: "line", icon: ChartLine },
  { k: "area", icon: ChartArea },
];

/** coverage status colors: out, under a month, healthy, overstocked */
const toneColor: Record<Tone, string> = { out: "var(--destructive)", low: "var(--warning)", ok: "var(--success)", over: "var(--chart-2)", idle: "var(--muted-foreground)" };

export function DashSummary({ root, stores, range }: { root: Location; stores: string[]; range: Span }) {
  const { t } = useT();
  const set = new Set(stores);
  // the dashboard covers the current month only: range = the 1st to today, compared with the same days of last month
  const prev = sameDaysLastMonth(range);
  const ym = range.from.slice(0, 7);
  const lastYm = addMonths(ym, -1);
  // every figure is for one item: different items are never added together
  const itemFlow = (itemId: string, metric: Metric, span: Span) => flowTotal({ stores: set, rootId: root.id, metric, itemId, span });

  // ---------- the cards: every antigen (an empty one matters), plus any other item that has stock ----------
  const stockOf = new Map(items.map((it) => [it.id, onHand(set, it.id)]));
  const shownItem = (it: Item) => it.type === "ANTIGEN" || (stockOf.get(it.id) ?? 0) > 0;
  // each antigen followed by its own diluent and supplies, then anything left over
  const byAntigen = antigens.flatMap((a) => [a, ...items.filter((it) => it.parentId === a.id)]);
  const tracked: Item[] = [...byAntigen, ...items.filter((it) => !byAntigen.includes(it))].filter(shownItem);
  const colorOf = (id: string) => palette[Math.max(0, tracked.findIndex((it) => it.id === id)) % palette.length];

  // ---------- every day of this month; days still to come stay empty ----------
  const days = daysOf({ from: range.from, to: lastDayOf(ym) });
  const elapsed = daysIn(range);
  const daily = (itemId: string, metric: Metric, span: Span = range) => dailyTotals({ stores: set, rootId: root.id, metric, itemId, span });

  // ---------- which item the supply chart follows: picked, else the busiest this month ----------
  const [focusPick, setFocus] = useState<string | null>(null);
  const busiest = tracked
    .map((it) => ({ id: it.id, n: itemFlow(it.id, "used", range) + itemFlow(it.id, "received", range) }))
    .sort((x, y) => y.n - x.n)[0]?.id;
  // a sentinel id when there is nothing to show, so nothing is summed by accident
  const focusId = (focusPick && tracked.some((it) => it.id === focusPick) ? focusPick : busiest) ?? "__none__";
  const focusName = tracked.find((it) => it.id === focusId)?.name ?? "—";
  const dayRows = (itemId: string, metric: Metric) => {
    const m = daily(itemId, metric);
    return days.map((d) => (d > range.to ? null : (m.get(d) ?? 0)));
  };
  const focusRec = dayRows(focusId, "received");
  const focusUsed = dayRows(focusId, "used");
  const focusWaste = dayRows(focusId, "wasted");
  const trend = days.map((d, i) => ({ period: d, received: focusRec[i], used: focusUsed[i], wasted: focusWaste[i] }));

  // ---------- coverage: months of stock left at the average use of the last 3 months ----------
  // a young system has less history: average over the days that have data, never over empty ones
  const firstDay = flows.reduce((m, f) => (set.has(f.locId) && f.day < m ? f.day : m), range.to);
  const back90 = addDays(range.to, -89);
  const useSpan: Span = { from: firstDay > back90 ? firstDay : back90, to: range.to };
  const useDays = daysIn(useSpan);
  /** average doses used per day over the last 3 months */
  const perDay = (id: string) => itemFlow(id, "used", useSpan) / useDays;
  const coverOf = (it: Item): Cover => {
    const doses = stockOf.get(it.id) ?? 0;
    const perMonth = perDay(it.id) * 30;
    const mo = perMonth > 0 ? doses / perMonth : null;
    const tone: Tone = doses === 0 ? "out" : mo === null ? "idle" : mo < 1 ? "low" : mo > 6 ? "over" : "ok";
    return { id: it.id, name: it.name, doses, months: mo, tone };
  };
  const monthsLabel = (c: Cover) =>
    c.tone === "out" ? t("dash.cover.out") : c.months === null ? "—" : t("dash.coverMonths", { n: c.months >= 10 ? String(Math.round(c.months)) : c.months.toFixed(1) });
  // the status card: every tracked item, worst first; doses expiring within 60 days shown apart
  const status = tracked
    .map((it) => ({ ...coverOf(it), color: colorOf(it.id), expiring: expiringSoon(set, it.id), perMonth: perDay(it.id) * 30, unit: it.baseUnit }))
    .sort((x, y) => tones.indexOf(x.tone) - tones.indexOf(y.tone) || (x.months ?? Infinity) - (y.months ?? Infinity));
  const mix: Record<Tone, number> = { out: 0, low: 0, ok: 0, over: 0, idle: 0 };
  status.forEach((c) => mix[c.tone]++);

  // ---------- stock level of the chosen item: today's stock, walked back day by day through every movement ----------
  const focusStock = stockOf.get(focusId) ?? 0;
  const focusRate = perDay(focusId);
  const net = dailyNet({ stores: set, itemId: focusId, span: { from: range.from, to: range.to } });
  const balanceOn = new Map<string, number>();
  let running = focusStock;
  for (const d of [...days].reverse()) {
    if (d > range.to) continue;
    balanceOn.set(d, Math.max(0, running));
    running -= net.get(d) ?? 0;
  }
  const daysLeft = focusRate > 0 ? Math.floor(focusStock / focusRate) : null;
  const runsOut = daysLeft === null ? null : addDays(range.to, daysLeft);
  const stockRows = days.map((d, i) => {
    const ahead = daysIn({ from: range.to, to: d }) - 1;
    return {
      period: d,
      balance: d > range.to ? null : (balanceOn.get(d) ?? 0),
      // from today on: where the stock heads at the average rate of use
      projected: d < range.to || focusRate <= 0 ? null : Math.max(0, Math.round(focusStock - focusRate * ahead)),
      used: focusUsed[i],
      wasted: focusWaste[i],
    };
  });
  const deliveries = days.filter((d, i) => (focusRec[i] ?? 0) > 0).map((d) => ({ day: d, qty: focusRec[days.indexOf(d)] ?? 0, at: balanceOn.get(d) ?? 0 }));
  const flowTop = Math.max(1, ...stockRows.map((r) => (r.used ?? 0) + (r.wasted ?? 0)));
  const usedMonth = itemFlow(focusId, "used", range);
  const wastedMonth = itemFlow(focusId, "wasted", range);

  // ---------- one card per item, in catalogue order so colors stay put ----------
  const rate = (w: number, u: number) => (w + u > 0 ? (w / (w + u)) * 100 : 0);
  const stats: AntigenStat[] = tracked.map((it) => {
    const used = itemFlow(it.id, "used", range);
    const wasted = itemFlow(it.id, "wasted", range);
    const usedDays = daily(it.id, "used");
    return {
      ...coverOf(it),
      color: colorOf(it.id),
      unitLabel: it.baseUnit === "dose" ? t("kpi.onHand") : t("dash.onHandUnits", { unit: t("unit.pcs") }),
      used,
      usedChange: delta(used, itemFlow(it.id, "used", prev)),
      received: itemFlow(it.id, "received", range),
      wasted,
      rate: rate(wasted, used),
      spark: days.filter((d) => d <= range.to).map((d) => usedDays.get(d) ?? 0),
    };
  });

  // ---------- chart switcher: what to compare, which metric, which chart ----------
  const [view, setView] = useState<View>("flow");
  const [kind, setKind] = useState<Kind>("bar");
  const [metricPick, setMetric] = useState<Metric | null>(null);
  // default metric: used, or received when nothing was used yet
  const metric: Metric = metricPick ?? (trend.some((r) => (r.used ?? 0) > 0) ? "used" : "received");
  const [picked, setPicked] = useState<string[] | null>(null);
  const ranked = tracked.map((it) => ({ it, total: itemFlow(it.id, metric, range) })).sort((x, y) => y.total - x.total);
  // default: the 4 items with the most activity this month
  const active = ranked.filter((r) => r.total > 0);
  const chosen = (picked ?? (active.length ? active : ranked).slice(0, 4).map((r) => r.it.id)).filter((id) => tracked.some((it) => it.id === id));
  const toggleAntigen = (id: string) => setPicked(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);

  let series: Series[];
  let data: Record<string, number | string | null>[];
  if (view === "antigens") {
    const list = tracked.filter((it) => chosen.includes(it.id));
    series = list.map((it, i) => ({ key: `s${i}`, label: it.name, color: colorOf(it.id) }));
    const cols = list.map((it) => dayRows(it.id, metric));
    data = days.map((d, di) => {
      const row: Record<string, number | string | null> = { period: d };
      cols.forEach((c, i) => (row[`s${i}`] = c[di]));
      return row;
    });
  } else if (view === "yoy") {
    // this month day by day against last month's same day number
    series = [
      { key: "now", label: t("dash.yoy.now"), color: "var(--chart-1)" },
      { key: "before", label: t("dash.yoy.before"), color: "var(--chart-3)" },
    ];
    const now = dayRows(focusId, metric);
    const lastEnd = lastDayOf(lastYm);
    const before = daily(focusId, metric, { from: `${lastYm}-01`, to: lastEnd });
    data = days.map((d, i) => {
      const same = `${lastYm}-${d.slice(8, 10)}`;
      return { period: d, now: now[i], before: same <= lastEnd ? (before.get(same) ?? 0) : null };
    });
  } else {
    series = [
      { key: "balance", label: t("dash.s.balance"), color: "var(--chart-1)" },
      { key: "projected", label: t("dash.s.projected"), color: "var(--chart-1)" },
      { key: "used", label: t("metric.used"), color: "var(--chart-2)" },
      { key: "wasted", label: t("metric.wasted"), color: "var(--destructive)" },
    ];
    data = stockRows;
  }
  const config: ChartConfig = Object.fromEntries(series.map((s) => [s.key, { label: s.label, color: s.color }]));
  const hasData = data.some((r) => series.some((s) => Number(r[s.key]) > 0));
  const mark = (s: Series, i: number) => {
    const fill = `var(--color-${s.key})`;
    const dur = 500 + i * 80;
    if (kind === "line")
      return <Line key={s.key} type="monotone" dataKey={s.key} stroke={fill} strokeWidth={2} dot={{ r: 2.5 }} activeDot={{ r: 4.5, strokeWidth: 2, stroke: "var(--background)" }} animationDuration={dur} />;
    if (kind === "area")
      return <Area key={s.key} type="monotone" dataKey={s.key} stroke={fill} fill={`url(#fl-${s.key})`} strokeWidth={2.25} activeDot={{ r: 4.5, strokeWidth: 2, stroke: "var(--background)" }} animationDuration={dur} />;
    return <Bar key={s.key} dataKey={s.key} fill={`url(#fl-${s.key})`} radius={[5, 5, 0, 0]} maxBarSize={series.length > 3 ? 12 : 22} animationDuration={dur} />;
  };

  // ---------- what the chart says: patterns, never the KPI totals again ----------
  const sumOf = (key: string) => data.reduce((acc, r) => acc + Number(r[key] ?? 0), 0);
  const peakOf = (key: string) => {
    const top = data.reduce<Record<string, number | string | null> | null>((best, r) => (Number(r[key] ?? 0) > Number(best?.[key] ?? 0) ? r : best), null);
    return top ? date(String(top.period)) : "—";
  };
  const pct = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(0)}%`);
  const lead = series.length ? series.reduce((best, s) => (sumOf(s.key) > sumOf(best.key) ? s : best), series[0]) : null;
  const insights: { label: string; value: string }[] = !hasData
    ? []
    : view === "flow"
      ? [
          { label: t("dash.ins.perDay"), value: focusRate > 0 ? num(Math.round(focusRate)) : "—" },
          { label: t("dash.ins.daysLeft"), value: focusStock === 0 ? t("dash.cover.out") : daysLeft === null ? "—" : t("dash.daysN", { n: num(daysLeft) }) },
          { label: t("dash.ins.runsOut"), value: focusStock === 0 ? t("dash.cover.out") : runsOut ? date(runsOut) : "—" },
          { label: t("dash.ins.wasteRate"), value: usedMonth + wastedMonth > 0 ? `${rate(wastedMonth, usedMonth).toFixed(1)}%` : "—" },
        ]
      : view === "yoy"
        ? [
            { label: t("dash.ins.avg"), value: num(Math.round(sumOf("now") / elapsed)) },
            { label: t("dash.ins.peak"), value: peakOf("now") },
            // same days only, so a half-done month is not compared with a whole one
            { label: t("dash.ins.vsYear"), value: pct(delta(sumOf("now"), data.slice(0, elapsed).reduce((a, r) => a + Number(r.before ?? 0), 0))) },
          ]
        : [
            { label: t("dash.ins.top"), value: lead?.label ?? "—" },
            { label: t("dash.ins.peak"), value: lead ? peakOf(lead.key) : "—" },
            // the most active antigen's own average, never a sum across antigens
            { label: t("dash.ins.avg"), value: lead ? num(Math.round(sumOf(lead.key) / elapsed)) : "—" },
          ];
  const pickFocus = (id: string) => {
    setFocus(id);
    if (view === "antigens") setView("flow");
  };

  return (
    <>
      {/* one card per antigen: stock, cover and flows, each counted on its own */}
      <section aria-labelledby="dash-by-antigen" className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id="dash-by-antigen" className="text-base font-semibold tracking-tight">{t("dash.byAntigen")}</h2>
          <p className="text-xs text-pretty text-muted-foreground">{t("dash.byAntigenNote")}</p>
        </div>
        <div key={`${range.from}-${range.to}`} className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-4 animate-in fade-in duration-300">
          {stats.map((s) => (
            <AntigenCard key={s.id} s={s} coverText={monthsLabel(s)} selected={view !== "antigens" && s.id === focusId} onSelect={() => pickFocus(s.id)} />
          ))}
        </div>
      </section>

      {/* supply vs use, and coverage */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col rounded-2xl border bg-card p-4 shadow-card sm:p-5 lg:col-span-2">
          {/* header: title and note, chart type on the right */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-base font-semibold tracking-tight">{t(`dash.view.${view}`)}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">{t(`dash.view.${view}Sub`, { metric: t(`metric.${metric}`), antigen: focusName })}</p>
            </div>
            {view === "flow" ? (
              <ItemSelect value={focusId} items={tracked} colorOf={colorOf} onChange={setFocus} label={t("dash.pickAntigen")} />
            ) : (
              <Segmented
                value={kind}
                onChange={setKind}
                iconOnly
                label={t("dash.chartType")}
                options={kinds.map(({ k, icon }) => ({ id: k, label: t(`dash.chart.${k}`), icon }))}
              />
            )}
          </div>

          {/* controls: what to compare · metric */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Segmented
              value={view}
              onChange={setView}
              label={t("dash.compare")}
              options={[
                { id: "flow", label: t("dash.view.flow"), icon: ArrowLeftRight },
                { id: "antigens", label: t("dash.view.antigens"), icon: Syringe },
                { id: "yoy", label: t("dash.view.yoy"), icon: CalendarRange },
              ]}
            />
            {view !== "flow" && (
              <Segmented
                value={metric}
                onChange={setMetric}
                options={(["used", "received", "wasted"] as const).map((m) => ({ id: m, label: t(`metric.${m}`) }))}
              />
            )}
          </div>

          {view === "antigens" ? (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs text-muted-foreground">{t("dash.pickAntigens")}</span>
              {tracked.map((a) => {
                const on = chosen.includes(a.id);
                return (
                  <button
                    key={a.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleAntigen(a.id)}
                    className={cn(
                      "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors",
                      on ? "border-foreground/15 bg-foreground/[0.05] font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span className={cn("size-2 rounded-full transition-opacity", !on && "opacity-25")} style={{ background: colorOf(a.id) }} aria-hidden />
                    {a.name}
                  </button>
                );
              })}
            </div>
          ) : (
            <>
            {/* one item at a time: supply and use of different items are never stacked into one number */}
            {view === "yoy" && (
              <div className="mt-3">
                <ItemSelect value={focusId} items={tracked} colorOf={colorOf} onChange={setFocus} label={t("dash.pickAntigen")} />
              </div>
            )}
            {/* series key for the chosen item */}
            <ul className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              {view === "flow" ? (
                <>
                  <li className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-3.5 rounded-[3px] border border-chart-1 bg-chart-1/25" aria-hidden />
                    {t("dash.s.balance")}
                  </li>
                  <li className="inline-flex items-center gap-1.5">
                    <span className="w-3.5 border-t-2 border-dashed border-chart-1" aria-hidden />
                    {t("dash.s.projected")}
                  </li>
                  <li className="inline-flex items-center gap-1.5">
                    <span className="size-2.5 rounded-full border-2 border-chart-1 bg-card" aria-hidden />
                    {t("dash.s.delivery")}
                  </li>
                  <li className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-1.5 rounded-[2px] bg-chart-2" aria-hidden />
                    {t("metric.used")}
                  </li>
                  <li className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-1.5 rounded-[2px] bg-destructive" aria-hidden />
                    {t("metric.wasted")}
                  </li>
                </>
              ) : (
                series.map((s) => (
                  <li key={s.key} className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-full" style={{ background: s.color }} aria-hidden />
                    {s.label}
                  </li>
                ))
              )}
              <li className="inline-flex items-center gap-1.5">
                <span className="h-3 border-l border-dashed border-primary/70" aria-hidden />
                {t("dash.ins.range")}
              </li>
            </ul>
            </>
          )}

          {/* the chart always shows its axes; with nothing to draw a note sits on top */}
          <div className="relative mt-4 flex-1">
            <div className="dot-grid rounded-lg">
              <ChartContainer key={`${view}-${kind}-${view === "antigens" ? "" : focusId}`} config={config} className="aspect-auto h-[280px] w-full">
                <ComposedChart data={data} barGap={2} margin={{ left: -4, right: 12, top: view === "flow" ? 26 : 12 }}>
                  <defs>
                    {series.map((s) => (
                      <linearGradient key={s.key} id={`fl-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={`var(--color-${s.key})`} stopOpacity={kind === "area" || view === "flow" ? 0.3 : 1} />
                        <stop offset="100%" stopColor={`var(--color-${s.key})`} stopOpacity={kind === "area" || view === "flow" ? 0.02 : 0.55} />
                      </linearGradient>
                    ))}
                  </defs>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  {/* today: days to the right are still to come */}
                  <ReferenceLine x={range.to} stroke="var(--primary)" strokeOpacity={0.6} strokeDasharray="3 3" />
                  <XAxis dataKey="period" tickLine={false} axisLine={false} tickMargin={10} minTickGap={8} tickFormatter={(p: string) => String(Number(p.slice(8, 10)))} />
                  <YAxis tickLine={false} axisLine={false} width={44} tickFormatter={tickK} domain={hasData ? [0, "auto"] : [0, 1000]} />
                  {hasData && (
                    <ChartTooltip
                      cursor={{ fill: "var(--muted)", opacity: 0.5 }}
                      content={<ChartTooltipContent indicator="dot" labelFormatter={(_, p) => date(String(p?.[0]?.payload?.period ?? ""))} />}
                    />
                  )}
                  {view === "flow" ? (
                    <>
                      {/* use and waste sit low on their own scale, under the stock line */}
                      <YAxis yAxisId="flow" hide domain={[0, flowTop * 3.5]} />
                      <Bar yAxisId="flow" dataKey="used" stackId="out" fill="var(--color-used)" fillOpacity={0.7} maxBarSize={10} animationDuration={500} />
                      <Bar yAxisId="flow" dataKey="wasted" stackId="out" fill="var(--color-wasted)" radius={[3, 3, 0, 0]} maxBarSize={10} animationDuration={500} />
                      <Area type="monotone" dataKey="balance" stroke="var(--color-balance)" strokeWidth={2.25} fill="url(#fl-balance)" connectNulls={false} activeDot={{ r: 4.5, strokeWidth: 2, stroke: "var(--background)" }} animationDuration={600} />
                      <Line type="monotone" dataKey="projected" stroke="var(--color-projected)" strokeWidth={2} strokeDasharray="5 4" strokeOpacity={0.7} dot={false} activeDot={false} animationDuration={600} />
                      {deliveries.map((d) => (
                        <ReferenceDot
                          key={d.day}
                          x={d.day}
                          y={d.at}
                          r={5}
                          fill="var(--card)"
                          stroke="var(--chart-1)"
                          strokeWidth={2}
                          label={{ value: `+${tickK(d.qty)}`, position: "top", offset: 8, fontSize: 11, fontWeight: 600, fill: "var(--foreground)" }}
                        />
                      ))}
                    </>
                  ) : (
                    series.map(mark)
                  )}
                </ComposedChart>
              </ChartContainer>
            </div>
            {!hasData && (
              <div className="absolute inset-0 grid place-items-center pb-8">
                <div className="flex flex-col items-center gap-2 rounded-xl border bg-card/95 px-5 py-4 text-center shadow-card backdrop-blur-sm">
                  <span className="grid size-9 place-items-center rounded-lg bg-brand-soft text-brand" aria-hidden>
                    <BarChart3 className="size-4" />
                  </span>
                  <p className="text-sm font-medium">{view === "antigens" && series.length === 0 ? t("dash.pickNone") : t("dash.noTrendRange")}</p>
                  {view !== "flow" && metric !== "received" && series.length > 0 && (
                    <Button size="sm" variant="outline" onClick={() => setMetric("received")}>
                      {t("metric.received")}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* three readings of the chart */}
          {insights.length > 0 && (
            <dl className={cn("mt-4 grid divide-x border-t pt-4", insights.length > 3 ? "grid-cols-2 gap-y-3 sm:grid-cols-4" : "grid-cols-3")}>
              {insights.map((i) => (
                <div key={i.label} className="min-w-0 px-3 first:pl-0 last:pr-0">
                  <dt className="truncate text-xs text-muted-foreground">{i.label}</dt>
                  <dd className="mt-1 truncate text-sm font-semibold tabular">{i.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        {/* stock status: every item on a 0–6 month scale, worst first; click one to follow it in the chart */}
        <div className="flex min-w-0 flex-col rounded-2xl border bg-card p-4 shadow-card sm:p-5">
          <h3 className="text-base font-semibold tracking-tight">{t("dash.coverTitle")}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("dash.coverSub")}</p>

          {/* the spread in one line */}
          <div className="mt-4 flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden>
            {tones.filter((k) => mix[k] > 0).map((k) => (
              <div key={k} className="h-full transition-[width] duration-500" style={{ width: `${(mix[k] / Math.max(status.length, 1)) * 100}%`, background: toneColor[k] }} />
            ))}
          </div>
          <ul className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-xs">
            {tones.filter((k) => mix[k] > 0).map((k) => (
              <li key={k} className="inline-flex items-center gap-1.5 text-muted-foreground">
                <span className="size-2 rounded-full" style={{ background: toneColor[k] }} aria-hidden />
                {t(`dash.cover.${k}`)}
                <span className="font-semibold text-foreground tabular">{mix[k]}</span>
              </li>
            ))}
          </ul>

          <div className="mt-4 border-t pt-3">
            <div className="mb-1 flex items-center justify-between text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
              <span>{t("dash.coverWorst")}</span>
              <span className="normal-case tabular">0 · 1 · 6 {t("dash.mo")}</span>
            </div>
            <ul className="-mx-1.5 space-y-0.5">
              {status.map((c) => {
                const pct = c.tone === "out" || c.months === null ? 0 : Math.max(3, Math.min(100, (c.months / 6) * 100));
                const expPct = c.months === null || c.perMonth <= 0 ? 0 : Math.min(pct, (c.expiring / c.perMonth / 6) * 100);
                const tone = toneColor[c.tone];
                const on = view !== "antigens" && c.id === focusId;
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => pickFocus(c.id)}
                      className={cn("w-full rounded-lg px-1.5 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 outline-none", on && "bg-muted/60")}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          <span className="size-2 shrink-0 rounded-full" style={{ background: c.color }} aria-hidden />
                          <span className="truncate font-medium">{c.name}</span>
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-2">
                          {c.months !== null && c.tone !== "out" && <span className="font-semibold tabular">{monthsLabel(c)}</span>}
                          <span
                            className="inline-flex h-5 items-center rounded-full px-2 text-[11px] font-semibold whitespace-nowrap"
                            style={{ color: tone, background: `color-mix(in oklch, ${tone} 14%, transparent)` }}
                          >
                            {t(`dash.cover.${c.tone}`)}
                          </span>
                        </span>
                      </div>
                      {/* months on a 0–6 scale: under 1 month is the danger band */}
                      <div className="relative mt-2 h-2 overflow-hidden rounded-full bg-muted">
                        <div className="absolute inset-y-0 left-0 w-1/6 bg-destructive/10" aria-hidden />
                        <div className="absolute inset-y-0 left-1/6 w-px bg-background" aria-hidden />
                        <div className="absolute inset-y-0 left-0 rounded-full transition-[width] duration-500" style={{ width: `${pct}%`, background: tone }} />
                        {expPct > 0 && (
                          <div
                            className="absolute inset-y-0 rounded-r-full bg-[repeating-linear-gradient(135deg,var(--warning)_0_3px,transparent_3px_6px)]"
                            style={{ left: `${pct - expPct}%`, width: `${expPct}%` }}
                            title={t("dash.expiringN", { n: num(c.expiring) })}
                          />
                        )}
                      </div>
                      <p className="mt-1.5 flex flex-wrap gap-x-2 text-[11px] text-muted-foreground tabular">
                        <span>{num(c.doses)} {c.unit === "dose" ? t("dash.doses") : t("unit.pcs")}</span>
                        {c.expiring > 0 && <span className="text-warning">· {t("dash.expiringN", { n: num(c.expiring) })}</span>}
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </div>
    </>
  );
}

/** picks one item for the chart: each antigen followed by its diluent, with its chart color */
function ItemSelect({ value, items: list, colorOf, onChange, label }: { value: string; items: Item[]; colorOf: (id: string) => string; onChange: (id: string) => void; label: string }) {
  return (
    <Select value={list.some((it) => it.id === value) ? value : undefined} onValueChange={onChange}>
      <SelectTrigger size="sm" className="w-44 shrink-0" aria-label={label}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent align="end">
        {list.map((it) => (
          <SelectItem key={it.id} value={it.id}>
            <span className="size-2 shrink-0 rounded-full" style={{ background: colorOf(it.id) }} aria-hidden />
            {it.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** pill switch; `iconOnly` keeps the label for screen readers and the hover title */
export function Segmented<T extends string>({ value, onChange, options, iconOnly = false, label: groupLabel }: {
  value: T; onChange: (v: T) => void; options: { id: T; label: string; icon?: LucideIcon; disabled?: boolean }[]; iconOnly?: boolean; label?: string;
}) {
  return (
    <div className="flex items-center rounded-lg border bg-muted/40 p-0.5" role="group" aria-label={groupLabel}>
      {options.map(({ id, label, icon: I, disabled }) => (
        <button
          key={id}
          type="button"
          disabled={disabled}
          aria-pressed={value === id}
          aria-label={iconOnly ? label : undefined}
          title={iconOnly ? label : undefined}
          onClick={() => onChange(id)}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs whitespace-nowrap text-muted-foreground transition-all hover:text-foreground disabled:pointer-events-none disabled:opacity-40",
            iconOnly && "px-2",
            value === id && "bg-background font-medium text-foreground shadow-xs",
          )}
        >
          {I && <I className="size-3.5" aria-hidden />}
          {!iconOnly && label}
        </button>
      ))}
    </div>
  );
}
