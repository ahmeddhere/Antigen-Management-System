"use client";
// Summary panel: headline figures for the range, a 12-month supply-vs-use chart and stock coverage per antigen.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDownRight, ArrowLeftRight, ArrowUpRight, BarChart3, CalendarRange, ChartArea, ChartColumn, ChartLine, Syringe, type LucideIcon } from "lucide-react";
import { Area, Bar, CartesianGrid, Cell, ComposedChart, Line, Pie, PieChart, ReferenceArea, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { EmptyState } from "./common";
import { Segmented } from "./dash-compare";
import { useT } from "@/lib/i18n";
import { antigens, items, locById, type Location } from "@/lib/model";
import { monthLabel, num } from "@/lib/format";
import { addMonths, delta, monthsOf, previousRange } from "@/lib/range";
import { flowTotal, onHand, type Metric, type Span } from "@/lib/dash";
import { cn } from "@/lib/utils";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";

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
function Delta({ value, inverse = false, pts = false }: { value: number | null; inverse?: boolean; pts?: boolean }) {
  if (value === null) return null;
  const up = value > 0.05;
  const down = value < -0.05;
  const good = inverse ? down : up;
  const bad = inverse ? up : down;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular",
        good ? "bg-success-soft text-success" : bad ? "bg-destructive-soft text-destructive" : "bg-muted text-muted-foreground",
      )}
    >
      {(up || down) && <Icon className="size-3" aria-hidden />}
      {value > 0 ? "+" : ""}
      {value.toFixed(1)}
      {pts ? " pt" : "%"}
    </span>
  );
}

/** smooth mini area chart, no axes */
function Spark({ values, id }: { values: number[]; id: string }) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * 100, 30 - (v / max) * 26] as const);
  const line = pts.map(([x, y]) => `${x},${y}`).join(" ");
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="h-6 w-full" aria-hidden>
      <defs>
        <linearGradient id={`sp-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity={0.22} />
          <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
        </linearGradient>
      </defs>
      <polygon points={`0,32 ${line} 100,32`} fill={`url(#sp-${id})`} />
      <polyline points={line} fill="none" stroke="currentColor" strokeWidth={1.75} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function Kpi({ label, value, format = (n) => num(Math.round(n)), accent, change, inverse, pts, note, foot, spark, id }: {
  label: string; value: number; format?: (n: number) => string; accent: string;
  change?: number | null; inverse?: boolean; pts?: boolean; note?: ReactNode; foot?: ReactNode; spark?: number[]; id: string;
}) {
  const shown = useCountUp(value);
  const textTone = accent.split(" ").filter((c) => c.startsWith("text-") || c.startsWith("dark:text-")).join(" ");
  const hasSub = note !== undefined || (change !== undefined && change !== null);
  return (
    <div className="flex min-w-0 flex-col gap-2 p-3 sm:px-4 sm:py-3">
      <p className="truncate text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</p>
      <div className="flex flex-col gap-1.5">
        <p className="text-[22px] leading-none font-semibold tracking-tight tabular">{format(shown)}</p>
        {hasSub && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground tabular">
            {note}
            {change !== undefined && <Delta value={change} inverse={inverse} pts={pts} />}
          </div>
        )}
      </div>
      {spark && (
        <div className={cn("-mx-1 -mb-1", textTone)}>
          <Spark values={spark} id={id} />
        </div>
      )}
      {foot && <div className="mt-auto text-xs text-muted-foreground">{foot}</div>}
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

const toneBar: Record<Tone, string> = { out: "bg-destructive", low: "bg-warning", ok: "bg-success", over: "bg-chart-1" };
/** one blue family, lightest slice first, like the reference pie */
const shade = (i: number, n: number) => `color-mix(in oklch, #2563eb ${n > 1 ? 40 + (i / (n - 1)) * 60 : 100}%, #bfdbfe)`;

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

  // ---------- 12 months ending with the range's last month ----------
  const endM = range.to.slice(0, 7);
  const months = monthsOf({ from: `${addMonths(endM, -11)}-01`, to: range.to });
  const inRange = new Set(monthsOf(range));
  const trend = months.map((m) => ({ period: m, received: perMonth("received", m), used: perMonth("used", m), wasted: perMonth("wasted", m) }));
  const shadeFrom = months.find((m) => inRange.has(m));
  const shadeTo = [...months].reverse().find((m) => inRange.has(m));
  const spark6 = (k: "used" | "received") => trend.slice(-6).map((r) => r[k]);
  const rateSpark = trend.slice(-6).map((r) => rate(r.wasted, r.used));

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
  // every item in the store (vaccines, diluents, supplies) for the chart
  const coverOf = (id: string, name: string): Cover => {
    const doses = onHand(set, id);
    const avg = flowTotal({ stores: set, rootId: root.id, metric: "used", itemId: id, months: last3 }) / 3;
    const mo = avg > 0 ? doses / avg : null;
    const tone: Tone = doses === 0 ? "out" : mo !== null && mo < 1 ? "low" : mo !== null && mo > 6 ? "over" : "ok";
    return { id, name, doses, months: mo, tone };
  };
  const stock = items.map((i) => coverOf(i.id, i.name)).sort((x, y) => y.doses - x.doses);
  const monthsLabel = (c: Cover) =>
    c.tone === "out" ? t("dash.cover.out") : c.months === null ? "—" : t("dash.coverMonths", { n: c.months >= 10 ? String(Math.round(c.months)) : c.months.toFixed(1) });
  const stockConfig: ChartConfig = { doses: { label: t("kpi.onHand") } };
  const pie = stock.filter((c) => c.doses > 0);
  // stock-outs per store: doses to send to cover one month at the last 3 months' average use
  const gaps = stores
    .filter((sid) => locById(sid).active)
    .flatMap((sid) => {
      const one = new Set([sid]);
      return antigens
        .filter((a) => onHand(one, a.id) === 0)
        .map((a) => Math.ceil(flowTotal({ stores: one, rootId: root.id, metric: "used", itemId: a.id, months: last3 }) / 3));
    });
  const refillDoses = gaps.reduce((s, n) => s + n, 0);
  const mix: Record<Tone, number> = { out: 0, low: 0, ok: 0, over: 0 };
  covers.forEach((c) => mix[c.tone]++);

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

  return (
    <>
      {/* KPI strip */}
      <div
        key={`${range.from}-${range.to}`}
        className="grid grid-cols-2 gap-2 animate-in fade-in duration-300 sm:grid-cols-3 lg:grid-cols-5 [&>*]:rounded-xl [&>*]:border [&>*]:bg-card [&>*]:shadow-card"
      >
        <Kpi
          id="onhand"
          label={t("kpi.onHand")}
          value={totalOnHand}
         
          accent="bg-violet-500/10 text-violet-600 dark:text-violet-400"
          foot={
            <div className="space-y-1.5">
              <div className="flex h-1.5 gap-px overflow-hidden rounded-full bg-muted">
                {(["ok", "over", "low", "out"] as const).map((k) => (
                  <span key={k} className={cn("h-full transition-all", toneBar[k])} style={{ width: `${(mix[k] / Math.max(covers.length, 1)) * 100}%` }} />
                ))}
              </div>
              <p>
                {(["ok", "over", "low", "out"] as const)
                  .filter((k) => mix[k] > 0)
                  .map((k) => `${mix[k]} ${t(`dash.cover.${k}`).toLowerCase()}`)
                  .join(" · ")}
              </p>
            </div>
          }
        />
        <Kpi
          id="refill"
          label={t("kpi.refillDoses")}
          value={refillDoses}
          accent="bg-destructive/10 text-destructive"
        />
        <Kpi id="used" label={t("dash.used")} value={usedNow} change={delta(usedNow, usedPrev)} accent="bg-primary/10 text-primary" spark={spark6("used")} />
        <Kpi id="rec" label={t("dash.received")} value={recNow} change={delta(recNow, flow("received", prev))} accent="bg-sky-500/10 text-sky-600 dark:text-sky-400" spark={spark6("received")} />
        <Kpi
          id="waste"
          label={t("dash.wasteRate")}
          value={wastedNow}
          note={<span className="font-medium">{rateNow.toFixed(1)}%</span>}
          change={usedPrev + wastedPrev > 0 ? rateNow - ratePrev : null}
          inverse
          pts
         
          accent="bg-amber-500/10 text-amber-600 dark:text-amber-400"
          spark={rateSpark}
        />
      </div>

      {/* supply vs use, and coverage */}
      <div className="grid gap-3 lg:grid-cols-3">
        <div className="min-w-0 rounded-xl border bg-card p-4 shadow-card sm:p-5 lg:col-span-2">
          <h3 className="mb-3 text-sm font-semibold">{t(`dash.view.${view}`)}</h3>
          {/* controls: what to compare · metric · chart type */}
          <div className="flex flex-wrap items-center justify-between gap-2">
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
            <div className="flex flex-wrap items-center gap-2">
              {view !== "flow" && (
                <Segmented
                  value={metric}
                  onChange={setMetric}
                  options={(["used", "received", "wasted"] as const).map((m) => ({ id: m, label: t(`metric.${m}`) }))}
                />
              )}
              <Segmented
                value={kind}
                onChange={setKind}
                iconOnly
                label={t("dash.chartType")}
                options={kinds.map(({ k, icon }) => ({ id: k, label: t(`dash.chart.${k}`), icon }))}
              />
            </div>
          </div>
          {view === "antigens" && (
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
          )}
          {view === "antigens" && series.length === 0 ? (
            <EmptyState className="mt-4 rounded-lg border border-dashed" title={t("dash.pickNone")} />
          ) : hasData ? (
            <div className="dot-grid mt-4 rounded-lg">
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
                <YAxis tickLine={false} axisLine={false} width={44} tickFormatter={tickK} />
                <ChartTooltip
                  cursor={{ fill: "var(--muted)", opacity: 0.5 }}
                  content={<ChartTooltipContent indicator="dot" labelFormatter={(_, p) => monthLabel(String(p?.[0]?.payload?.period ?? ""))} />}
                />
                <ChartLegend content={<ChartLegendContent />} />
                {series.map(mark)}
              </ComposedChart>
            </ChartContainer>
            </div>
          ) : (
            <EmptyState
              className="mt-4 rounded-lg border border-dashed"
              icon={BarChart3}
              title={t("dash.noTrendRange")}
              action={
                view !== "flow" && metric !== "received" ? (
                  <Button size="sm" variant="outline" onClick={() => setMetric("received")}>
                    {t("metric.received")}
                  </Button>
                ) : undefined
              }
            />
          )}
        </div>

        <div className="flex min-w-0 flex-col rounded-xl border bg-card p-4 shadow-card sm:p-5">
          <h3 className="mb-3 text-sm font-semibold">{t("dash.coverTitle")}</h3>
          <div className="flex-1">
            {pie.length ? (
              <ChartContainer config={stockConfig} className="mx-auto aspect-auto h-[240px] w-full [&_.recharts-surface]:overflow-visible">
                <PieChart margin={{ top: 8, right: 8, bottom: 8, left: 8 }}>
                  <ChartTooltip
                    content={
                      <ChartTooltipContent
                        hideIndicator
                        labelFormatter={(_, p) => String(p?.[0]?.payload?.name ?? "")}
                        formatter={(_, __, item) => {
                          const c = item.payload as Cover;
                          return (
                            <span className="tabular">
                              {num(c.doses)} · {monthsLabel(c)}
                            </span>
                          );
                        }}
                      />
                    }
                  />
                  <Pie
                    data={pie}
                    dataKey="doses"
                    nameKey="name"
                    outerRadius="78%"
                    stroke="var(--card)"
                    strokeWidth={0}
                    labelLine={false}
                    animationDuration={600}
                    label={({ x, y, cx, value }) => (
                      <text x={x} y={y} textAnchor={x > cx ? "start" : "end"} dominantBaseline="central" className="fill-foreground text-xs tabular">
                        {num(Number(value))}
                      </text>
                    )}
                  >
                    {pie.map((c, i) => (
                      <Cell key={c.id} fill={shade(i, pie.length)} />
                    ))}
                  </Pie>
                </PieChart>
              </ChartContainer>
            ) : (
              <p className="grid h-[200px] place-items-center text-sm text-muted-foreground">—</p>
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 border-t pt-3 text-[11px] text-muted-foreground">
            {pie.map((c, i) => (
              <span key={c.id} className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full" style={{ background: shade(i, pie.length) }} aria-hidden />
                {c.name}
              </span>
            ))}
          </div>
          <p className="mt-2 text-center text-xs text-muted-foreground">
            <span className="font-semibold text-foreground tabular">{num(pie.reduce((s, c) => s + c.doses, 0))}</span> {t("kpi.onHand").toLowerCase()}
          </p>
        </div>
      </div>
    </>
  );
}
