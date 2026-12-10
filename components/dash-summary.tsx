"use client";
// Summary panel: headline figures for the range, a 12-month supply-vs-use chart and a stock coverage donut.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowDownRight, ArrowLeftRight, ArrowUpRight, BarChart3, CalendarRange, ChartArea, ChartColumn, ChartLine, Package, Syringe, Trash2, Truck, type LucideIcon } from "lucide-react";
import { Area, Bar, CartesianGrid, Cell, ComposedChart, Line, Pie, PieChart, ReferenceArea, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { antigens, type Location } from "@/lib/model";
import { monthLabel, num } from "@/lib/format";
import { addMonths, delta, monthsOf, previousRange } from "@/lib/range";
import { flowTotal, onHand, type Metric, type Span } from "@/lib/dash";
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

/** one KPI card: title with a small icon, then the figure with its 12-month trend, then the change pill and its note */
function Kpi({ label, value, format = (n) => num(Math.round(n)), icon: Icon, featured = false, change, inverse, pts, sub, spark, sparkColor = "var(--brand)" }: {
  label: string; value: number; format?: (n: number) => string; icon: LucideIcon; featured?: boolean;
  change?: number | null; inverse?: boolean; pts?: boolean; sub?: ReactNode; spark?: number[]; sparkColor?: string;
}) {
  const shown = useCountUp(value);
  return (
    <div
      className={cn(
        "group flex min-w-0 flex-col justify-between gap-4 rounded-2xl border p-5 shadow-card transition-[border-color,box-shadow] duration-200",
        featured
          ? "border-transparent bg-[linear-gradient(135deg,var(--sidebar)_35%,color-mix(in_oklch,var(--sidebar),var(--brand)_40%))] text-sidebar-foreground dark:border-brand/25"
          : "bg-card hover:border-foreground/15",
      )}
    >
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "grid size-7 shrink-0 place-items-center rounded-lg",
            featured ? "bg-sidebar-primary text-sidebar-primary-foreground" : "bg-muted text-foreground/80",
          )}
          aria-hidden
        >
          <Icon className="size-3.5" />
        </span>
        <p className={cn("truncate text-sm font-medium", featured ? "text-sidebar-foreground/85" : "text-foreground")}>{label}</p>
      </div>
      <div className="space-y-2.5">
        <div className="flex items-end justify-between gap-3">
          <p className="text-[28px] leading-none font-semibold tracking-tight tabular">{format(shown)}</p>
          {spark && <Spark values={spark} color={sparkColor} />}
        </div>
        <div
          title={typeof sub === "string" ? sub : undefined}
          className={cn("flex h-5 min-w-0 items-center gap-1.5 text-xs whitespace-nowrap", featured ? "text-sidebar-foreground/75" : "text-muted-foreground")}
        >
          {change !== undefined && change !== null && <Delta value={change} inverse={inverse} pts={pts} onDark={featured} />}
          {sub && <span className="truncate">{sub}</span>}
        </div>
      </div>
    </div>
  );
}

type Tone = "out" | "low" | "ok" | "over";
type Cover = { id: string; name: string; doses: number; months: number | null; tone: Tone };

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
const toneColor: Record<Tone, string> = { out: "var(--destructive)", low: "var(--warning)", ok: "var(--success)", over: "var(--chart-2)" };

export function DashSummary({ root, stores, range }: { root: Location; stores: string[]; range: Span }) {
  const { t } = useT();
  const set = new Set(stores);
  const prev = previousRange(range);
  const flow = (metric: Metric, span: Span) => flowTotal({ stores: set, rootId: root.id, metric, span });
  const perMonth = (metric: Metric, m: string) => flowTotal({ stores: set, rootId: root.id, metric, months: new Set([m]) });

  // ---------- headline figures ----------
  const usedNow = flow("used", range);
  const recNow = flow("received", range);
  const wastedNow = flow("wasted", range);
  const usedPrev = flow("used", prev);
  const wastedPrev = flow("wasted", prev);
  const rate = (w: number, u: number) => (w + u > 0 ? (w / (w + u)) * 100 : 0);
  const rateNow = rate(wastedNow, usedNow);
  const ratePrev = rate(wastedPrev, usedPrev);
  const totalOnHand = onHand(set);
  const since = t("range.vsPrev", { n: String(Math.round((Date.parse(range.to) - Date.parse(range.from)) / 864e5) + 1) });

  // ---------- 12 months ending with the range's last month ----------
  const endM = range.to.slice(0, 7);
  const months = monthsOf({ from: `${addMonths(endM, -11)}-01`, to: range.to });
  const inRange = new Set(monthsOf(range));
  const trend = months.map((m) => ({ period: m, received: perMonth("received", m), used: perMonth("used", m), wasted: perMonth("wasted", m) }));
  const shadeFrom = months.find((m) => inRange.has(m));
  const shadeTo = [...months].reverse().find((m) => inRange.has(m));

  // ---------- coverage: months of stock at the last 3 months' average use ----------
  const last3 = new Set(months.slice(-3));
  const covers: Cover[] = antigens
    .map((a) => {
      const doses = onHand(set, a.id);
      const avg = flowTotal({ stores: set, rootId: root.id, metric: "used", itemId: a.id, months: last3 }) / 3;
      const mo = avg > 0 ? doses / avg : null;
      const tone: Tone = doses === 0 ? "out" : mo !== null && mo < 1 ? "low" : mo !== null && mo > 6 ? "over" : "ok";
      return { id: a.id, name: a.name, doses, months: mo, tone };
    })
    .sort((x, y) => (x.doses === 0 ? -1 : 0) - (y.doses === 0 ? -1 : 0) || (x.months ?? Infinity) - (y.months ?? Infinity) || x.doses - y.doses);
  const monthsLabel = (c: Cover) =>
    c.tone === "out" ? t("dash.cover.out") : c.months === null ? "—" : t("dash.coverMonths", { n: c.months >= 10 ? String(Math.round(c.months)) : c.months.toFixed(1) });
  const stockConfig: ChartConfig = { doses: { label: t("kpi.onHand") } };
  const mix: Record<Tone, number> = { out: 0, low: 0, ok: 0, over: 0 };
  covers.forEach((c) => mix[c.tone]++);
  const toneSlices = (["out", "low", "ok", "over"] as const).filter((k) => mix[k] > 0).map((k) => ({ tone: k, n: mix[k], label: t(`dash.cover.${k}`) }));

  // ---------- chart switcher: what to compare, which metric, which chart ----------
  const [view, setView] = useState<View>("flow");
  const [kind, setKind] = useState<Kind>("bar");
  const [metricPick, setMetric] = useState<Metric | null>(null);
  // default metric: used, or received when nothing was used yet
  const metric: Metric = metricPick ?? (trend.some((r) => r.used > 0) ? "used" : "received");
  const [picked, setPicked] = useState<string[] | null>(null);
  const ranked = antigens
    .map((a) => ({ a, total: flowTotal({ stores: set, rootId: root.id, metric, itemId: a.id, months: new Set(months) }) }))
    .sort((x, y) => y.total - x.total);
  // default: the 4 antigens with the most activity
  const active = ranked.filter((r) => r.total > 0);
  const chosen = picked ?? (active.length ? active : ranked).slice(0, 4).map((r) => r.a.id);
  const toggleAntigen = (id: string) => setPicked(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);

  let series: Series[];
  let data: Record<string, number | string>[];
  if (view === "antigens") {
    const list = antigens.filter((a) => chosen.includes(a.id));
    series = list.map((a, i) => ({ key: `s${i}`, label: a.name, color: palette[antigens.indexOf(a) % palette.length] }));
    data = months.map((m) => {
      const row: Record<string, number | string> = { period: m };
      list.forEach((a, i) => (row[`s${i}`] = flowTotal({ stores: set, rootId: root.id, metric, itemId: a.id, months: new Set([m]) })));
      return row;
    });
  } else if (view === "yoy") {
    series = [
      { key: "now", label: t("dash.yoy.now"), color: "var(--chart-1)" },
      { key: "before", label: t("dash.yoy.before"), color: "var(--chart-3)" },
    ];
    data = months.map((m) => ({ period: m, now: perMonth(metric, m), before: perMonth(metric, addMonths(m, -12)) }));
  } else {
    series = [
      { key: "received", label: t("metric.received"), color: "var(--chart-2)" },
      { key: "used", label: t("metric.used"), color: "var(--chart-1)" },
      { key: "wasted", label: t("metric.wasted"), color: "var(--chart-5)" },
    ];
    data = trend;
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
    const top = data.reduce<Record<string, number | string> | null>((best, r) => (Number(r[key] ?? 0) > Number(best?.[key] ?? 0) ? r : best), null);
    return top ? monthLabel(String(top.period)) : "—";
  };
  const pct = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(0)}%`);
  const lead = series.length ? series.reduce((best, s) => (sumOf(s.key) > sumOf(best.key) ? s : best), series[0]) : null;
  const insights: { label: string; value: string }[] = !hasData
    ? []
    : view === "flow"
      ? [
          { label: t("dash.ins.avg"), value: num(Math.round(sumOf("used") / months.length)) },
          { label: t("dash.ins.peak"), value: peakOf(sumOf("used") > 0 ? "used" : "received") },
          { label: t("dash.ins.useRate"), value: sumOf("received") > 0 ? `${Math.round((sumOf("used") / sumOf("received")) * 100)}%` : "—" },
        ]
      : view === "yoy"
        ? [
            { label: t("dash.ins.avg"), value: num(Math.round(sumOf("now") / months.length)) },
            { label: t("dash.ins.peak"), value: peakOf("now") },
            { label: t("dash.ins.vsYear"), value: pct(delta(sumOf("now"), sumOf("before"))) },
          ]
        : [
            { label: t("dash.ins.top"), value: lead?.label ?? "—" },
            { label: t("dash.ins.peak"), value: lead ? peakOf(lead.key) : "—" },
            { label: t("dash.ins.avg"), value: num(Math.round(series.reduce((acc, s) => acc + sumOf(s.key), 0) / months.length)) },
          ];
  const stocked = covers.filter((c) => c.doses > 0).length;

  return (
    <>
      {/* KPI cards */}
      <div key={`${range.from}-${range.to}`} className="grid grid-cols-2 gap-4 animate-in fade-in duration-300 xl:grid-cols-4">
        <Kpi
          label={t("kpi.onHand")}
          value={totalOnHand}
          icon={Package}
          featured
          sub={(["ok", "over", "low", "out"] as const)
            .filter((k) => mix[k] > 0)
            .map((k) => `${mix[k]} ${t(`dash.cover.${k}`).toLowerCase()}`)
            .join(" · ")}
        />
        <Kpi label={t("dash.used")} value={usedNow} change={delta(usedNow, usedPrev)} sub={since} icon={Syringe} spark={trend.map((r) => r.used)} sparkColor="var(--chart-1)" />
        <Kpi label={t("dash.received")} value={recNow} change={delta(recNow, flow("received", prev))} sub={since} icon={Truck} spark={trend.map((r) => r.received)} sparkColor="var(--chart-2)" />
        <Kpi
          label={t("dash.wasteRate")}
          value={wastedNow}
          change={usedPrev + wastedPrev > 0 ? rateNow - ratePrev : null}
          inverse
          pts
          sub={`${rateNow.toFixed(1)}%${usedPrev + wastedPrev > 0 ? ` · ${since}` : ""}`}
          icon={Trash2}
          spark={trend.map((r) => r.wasted)}
          sparkColor="var(--chart-5)"
        />
      </div>

      {/* supply vs use, and coverage */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col rounded-2xl border bg-card p-4 shadow-card sm:p-5 lg:col-span-2">
          {/* header: title and note, chart type on the right */}
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-base font-semibold tracking-tight">{t(`dash.view.${view}`)}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">{t(`dash.view.${view}Sub`, { metric: t(`metric.${metric}`) })}</p>
            </div>
            <Segmented
              value={kind}
              onChange={setKind}
              iconOnly
              label={t("dash.chartType")}
              options={kinds.map(({ k, icon }) => ({ id: k, label: t(`dash.chart.${k}`), icon }))}
            />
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
              {antigens.map((a, i) => {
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
                    <span className={cn("size-2 rounded-full transition-opacity", !on && "opacity-25")} style={{ background: palette[i % palette.length] }} aria-hidden />
                    {a.name}
                  </button>
                );
              })}
            </div>
          ) : (
            /* series key; the totals live in the KPI cards above */
            <ul className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              {series.map((s) => (
                <li key={s.key} className="inline-flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ background: s.color }} aria-hidden />
                  {s.label}
                </li>
              ))}
              {shadeFrom && (
                <li className="inline-flex items-center gap-1.5">
                  <span className="size-2.5 rounded-[3px] border border-dashed border-primary/50 bg-primary/10" aria-hidden />
                  {t("dash.ins.range")}
                </li>
              )}
            </ul>
          )}

          {/* the chart always shows its axes; with nothing to draw a note sits on top */}
          <div className="relative mt-4 flex-1">
            <div className="dot-grid rounded-lg">
              <ChartContainer key={`${view}-${kind}`} config={config} className="aspect-auto h-[280px] w-full">
                <ComposedChart data={data} barGap={2} margin={{ left: -4, right: 12, top: 12 }}>
                  <defs>
                    {series.map((s) => (
                      <linearGradient key={s.key} id={`fl-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={`var(--color-${s.key})`} stopOpacity={kind === "area" ? 0.35 : 1} />
                        <stop offset="100%" stopColor={`var(--color-${s.key})`} stopOpacity={kind === "area" ? 0 : 0.55} />
                      </linearGradient>
                    ))}
                  </defs>
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  {shadeFrom && shadeTo && (
                    <ReferenceArea x1={shadeFrom} x2={shadeTo} fill="var(--primary)" fillOpacity={0.07} stroke="var(--primary)" strokeOpacity={0.3} strokeDasharray="3 3" ifOverflow="extendDomain" />
                  )}
                  <XAxis dataKey="period" tickLine={false} axisLine={false} tickMargin={10} tickFormatter={(p: string) => monthLabel(p).slice(0, 3)} />
                  <YAxis tickLine={false} axisLine={false} width={44} tickFormatter={tickK} domain={hasData ? [0, "auto"] : [0, 1000]} />
                  {hasData && (
                    <ChartTooltip
                      cursor={{ fill: "var(--muted)", opacity: 0.5 }}
                      content={<ChartTooltipContent indicator="dot" labelFormatter={(_, p) => monthLabel(String(p?.[0]?.payload?.period ?? ""))} />}
                    />
                  )}
                  {series.map(mark)}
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
            <dl className="mt-4 grid grid-cols-3 divide-x border-t pt-4">
              {insights.map((i) => (
                <div key={i.label} className="min-w-0 px-3 first:pl-0 last:pr-0">
                  <dt className="truncate text-xs text-muted-foreground">{i.label}</dt>
                  <dd className="mt-1 truncate text-sm font-semibold tabular">{i.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        {/* coverage: how many antigens are stocked, the status spread, then the antigens running lowest */}
        <div className="flex min-w-0 flex-col rounded-2xl border bg-card p-4 shadow-card sm:p-5">
          <h3 className="text-base font-semibold tracking-tight">{t("dash.coverTitle")}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("dash.coverSub")}</p>

          <div className="relative mt-4">
            <ChartContainer config={stockConfig} className="mx-auto aspect-square h-[180px]">
              <PieChart>
                <ChartTooltip
                  content={
                    <ChartTooltipContent
                      hideIndicator
                      labelFormatter={(_, p) => String(p?.[0]?.payload?.label ?? "")}
                      formatter={(v) => <span className="tabular">{num(Number(v))}</span>}
                    />
                  }
                />
                <Pie
                  data={toneSlices}
                  dataKey="n"
                  nameKey="label"
                  innerRadius="72%"
                  outerRadius="100%"
                  paddingAngle={toneSlices.length > 1 ? 3 : 0}
                  cornerRadius={4}
                  stroke="none"
                  startAngle={90}
                  endAngle={-270}
                  animationDuration={600}
                >
                  {toneSlices.map((s) => (
                    <Cell key={s.tone} fill={toneColor[s.tone]} />
                  ))}
                </Pie>
              </PieChart>
            </ChartContainer>
            <div className="pointer-events-none absolute inset-0 grid place-items-center">
              <div className="text-center">
                <p className="text-2xl leading-none font-semibold tracking-tight tabular">
                  {stocked}
                  <span className="text-base font-medium text-muted-foreground">/{covers.length}</span>
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">{t("dash.coverStocked")}</p>
              </div>
            </div>
          </div>

          {/* status key with counts */}
          <ul className="mt-4 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs lg:grid-cols-1 xl:grid-cols-2">
            {(["out", "low", "ok", "over"] as const).map((k) => (
              <li key={k} className={cn("flex items-center justify-between gap-2", mix[k] === 0 && "opacity-45")}>
                <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  <span className="size-2 shrink-0 rounded-full" style={{ background: toneColor[k] }} aria-hidden />
                  <span className="truncate">{t(`dash.cover.${k}`)}</span>
                </span>
                <span className="font-semibold tabular">{mix[k]}</span>
              </li>
            ))}
          </ul>

          {/* antigens with the least stock left */}
          <div className="mt-4 border-t pt-3">
            <p className="mb-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{t("dash.coverWorst")}</p>
            <ul className="space-y-2.5">
              {covers.slice(0, 5).map((c) => (
                <li key={c.id} className="text-xs">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-medium">{c.name}</span>
                    <span className="shrink-0 text-muted-foreground tabular">{monthsLabel(c)}</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full transition-[width] duration-500"
                      style={{ width: `${c.tone === "out" ? 0 : c.months === null ? 100 : Math.max(4, Math.min(100, (c.months / 6) * 100))}%`, background: toneColor[c.tone] }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </>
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
