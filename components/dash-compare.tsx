"use client";
// One chart, three questions: which antigens move most, how antigens change month by month, and how places compare.
import { useMemo, useState } from "react";
import { BarChart3, CalendarRange, MapPin } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { useT } from "@/lib/i18n";
import { antigens, type Location } from "@/lib/model";
import { monthLabel } from "@/lib/format";
import { addMonths, monthsOf, previousRange } from "@/lib/range";
import { flowTotal, onHand, placesUnder, type Metric, type Span } from "@/lib/dash";
import { cn } from "@/lib/utils";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Button } from "@/components/ui/button";
import { EmptyState } from "./common";

type Mode = "antigens" | "months" | "places";

const PALETTE = [
  "var(--chart-1)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "oklch(0.6 0.16 300)",
  "oklch(0.68 0.13 195)", "oklch(0.62 0.15 140)", "oklch(0.7 0.12 50)", "oklch(0.55 0.1 260)", "oklch(0.66 0.17 350)",
];
const colorOf = (i: number) => PALETTE[Math.max(0, i) % PALETTE.length];
const tickK = (v: number) => (v >= 1000 ? `${Math.round(v / 100) / 10}k` : String(v));

/** pill switch; `iconOnly` keeps the label for screen readers and the hover title */
export function Segmented<T extends string>({ value, onChange, options, iconOnly = false, label: groupLabel }: {
  value: T; onChange: (v: T) => void; options: { id: T; label: string; icon?: typeof MapPin; disabled?: boolean }[]; iconOnly?: boolean; label?: string;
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

export function CompareChart({ root, scope, range }: { root: Location; scope: string[]; range: Span }) {
  const { t } = useT();
  const all = useMemo(() => new Set(scope), [scope]);
  const places = placesUnder(root, all);
  const hasPlaces = places.length > 1;
  const [modeRaw, setMode] = useState<Mode>("antigens");
  const mode: Mode = modeRaw === "places" && !hasPlaces ? "antigens" : modeRaw;
  const [metricRaw, setMetric] = useState<Metric>("used");
  const metric: Metric = mode === "months" && metricRaw === "onHand" ? "used" : metricRaw;
  /** antigens drawn as lines in months mode; null = the top 4 */
  const [picked, setPicked] = useState<string[] | null>(null);
  /** one antigen or all, for the places mode */
  const [placeItem, setPlaceItem] = useState("all");

  const prev = previousRange(range);
  const value = (stores: Set<string>, rootId: string, itemId: string | undefined, span: Span) =>
    metric === "onHand" ? onHand(stores, itemId) : flowTotal({ stores, rootId, metric, itemId, span });

  // months shown: the range's months, at least the 6 ending with its last month
  const endM = range.to.slice(0, 7);
  const rMonths = monthsOf(range);
  const months = monthsOf({ from: `${[rMonths[0], addMonths(endM, -5)].sort()[0]}-01`, to: range.to });

  const ranked = antigens.map((a) => ({ a, v: value(all, root.id, a.id, range) })).sort((x, y) => y.v - x.v);
  const lines = picked ?? ranked.slice(0, 4).map((r) => r.a.id);

  const pairConfig: ChartConfig = { now: { label: t("dash.thisRange"), color: "var(--chart-1)" }, before: { label: t("dash.prevPeriod"), color: "var(--chart-2)" } };
  let data: Record<string, string | number>[];
  let config: ChartConfig = pairConfig;
  if (mode === "antigens") {
    data = ranked.map(({ a, v }) => ({ name: a.name, now: v, ...(metric === "onHand" ? {} : { before: value(all, root.id, a.id, prev) }) }));
  } else if (mode === "months") {
    data = months.map((m) => {
      const row: Record<string, string | number> = { period: m };
      for (const id of lines) row[`a${id}`] = flowTotal({ stores: all, rootId: root.id, metric, itemId: id, months: new Set([m]) });
      return row;
    });
    config = Object.fromEntries(
      lines.map((id) => [`a${id}`, { label: antigens.find((a) => a.id === id)?.name ?? id, color: colorOf(antigens.findIndex((a) => a.id === id)) }]),
    );
  } else {
    const item = placeItem === "all" ? undefined : placeItem;
    data = places.map((p) => ({
      name: p.own ? t("dash.ownStore", { name: p.loc.name }) : p.loc.name,
      now: value(p.stores, p.loc.id, item, range),
      ...(metric === "onHand" ? {} : { before: value(p.stores, p.loc.id, item, prev) }),
    }));
  }
  const empty = data.every((r) => Object.entries(r).every(([k, v]) => k === "name" || k === "period" || !v));
  const many = mode !== "months" && data.length > 7;

  const metrics: { id: Metric; label: string; disabled?: boolean }[] = [
    { id: "used", label: t("metric.used") },
    { id: "received", label: t("metric.received") },
    { id: "wasted", label: t("metric.wasted") },
    { id: "onHand", label: t("metric.onHand"), disabled: mode === "months" },
  ];

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          value={mode}
          onChange={setMode}
          options={[
            { id: "antigens", label: t("mode.antigens"), icon: BarChart3 },
            { id: "months", label: t("mode.months"), icon: CalendarRange },
            ...(hasPlaces ? [{ id: "places" as const, label: t("mode.places"), icon: MapPin }] : []),
          ]}
        />
        <Segmented value={metric} onChange={setMetric} options={metrics} />
      </div>

      {mode === "months" && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-muted-foreground">{t("dash.pickAntigens")}</span>
          {antigens.map((a, i) => {
            const on = lines.includes(a.id);
            return (
              <button
                key={a.id}
                type="button"
                aria-pressed={on}
                onClick={() => setPicked(on ? lines.filter((x) => x !== a.id) : [...lines, a.id])}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors",
                  on ? "border-foreground/15 bg-foreground/[0.05] font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span className={cn("size-2 rounded-full transition-opacity", !on && "opacity-25")} style={{ background: colorOf(i) }} aria-hidden />
                {a.name}
              </button>
            );
          })}
        </div>
      )}

      {mode === "places" && (
        <div className="mt-3 flex items-center gap-2">
          <label htmlFor="cmp-item" className="text-xs text-muted-foreground">{t("col.antigen")}</label>
          <select
            id="cmp-item"
            value={placeItem}
            onChange={(e) => setPlaceItem(e.target.value)}
            className="h-8 rounded-lg border bg-background px-2 text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <option value="all">{t("dash.allAntigens")}</option>
            {antigens.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
      )}

      {empty ? (
        <EmptyState
          className="mt-4 rounded-lg border border-dashed"
          icon={BarChart3}
          title={t("dash.cmpEmpty", { metric: metrics.find((m) => m.id === metric)?.label.toLowerCase() ?? "" })}
          description={t("dash.cmpEmptyHint")}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {mode !== "months" && (
                <Button size="sm" variant="outline" onClick={() => setMode("months")}>
                  <CalendarRange aria-hidden />
                  {t("dash.cmpSeeMonths")}
                </Button>
              )}
              {mode !== "months" && metric !== "onHand" && (
                <Button size="sm" onClick={() => setMetric("onHand")}>
                  {t("dash.cmpSeeStock")}
                </Button>
              )}
            </div>
          }
        />
      ) : (
        <div className="dot-grid mt-4 rounded-lg">
          <ChartContainer key={`${mode}-${metric}`} config={config} className="aspect-auto h-[300px] w-full">
            {mode === "months" ? (
              <LineChart data={data} margin={{ left: -4, right: 12, top: 12 }}>
                <CartesianGrid vertical={false} strokeDasharray="3 3" />
                <XAxis dataKey="period" tickLine={false} axisLine={false} tickMargin={10} tickFormatter={(p: string) => monthLabel(p).slice(0, 3)} />
                <YAxis tickLine={false} axisLine={false} width={44} tickFormatter={tickK} />
                <ChartTooltip
                  cursor={{ strokeDasharray: "4 4" }}
                  content={<ChartTooltipContent indicator="dot" labelFormatter={(_, p) => monthLabel(String(p?.[0]?.payload?.period ?? ""))} />}
                />
                <ChartLegend content={<ChartLegendContent />} />
                {lines.map((id) => (
                  <Line
                    key={id}
                    type="monotone"
                    dataKey={`a${id}`}
                    stroke={`var(--color-a${id})`}
                    strokeWidth={2.25}
                    dot={{ r: 3 }}
                    activeDot={{ r: 5, strokeWidth: 2, stroke: "var(--background)" }}
                    animationDuration={600}
                  />
                ))}
              </LineChart>
            ) : (
              <BarChart data={data} barGap={3} margin={{ left: -4, right: 12, top: 12, bottom: many ? 30 : 0 }}>
                <defs>
                  <linearGradient id="cmpNow" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--color-now)" stopOpacity={1} />
                    <stop offset="100%" stopColor="var(--color-now)" stopOpacity={0.55} />
                  </linearGradient>
                </defs>
                <CartesianGrid vertical={false} strokeDasharray="3 3" />
                <XAxis
                  dataKey="name"
                  tickLine={false}
                  axisLine={false}
                  tickMargin={8}
                  interval={0}
                  angle={many ? -35 : 0}
                  textAnchor={many ? "end" : "middle"}
                  tickFormatter={(s: string) => (s.length > 14 ? `${s.slice(0, 13)}…` : s)}
                />
                <YAxis tickLine={false} axisLine={false} width={44} tickFormatter={tickK} />
                <ChartTooltip cursor={{ fill: "var(--muted)", opacity: 0.6 }} content={<ChartTooltipContent indicator="dot" />} />
                {metric !== "onHand" && <ChartLegend content={<ChartLegendContent />} />}
                {metric !== "onHand" && <Bar dataKey="before" fill="var(--color-before)" fillOpacity={0.6} radius={[5, 5, 0, 0]} maxBarSize={22} animationDuration={500} />}
                <Bar dataKey="now" fill="url(#cmpNow)" radius={[5, 5, 0, 0]} maxBarSize={22} animationDuration={600} />
              </BarChart>
            )}
          </ChartContainer>
        </div>
      )}
      <p className="mt-2 text-[11px] text-muted-foreground">
        {mode === "months" ? t("dash.compareMonthsNote") : metric === "onHand" ? t("dash.compareNowNote") : t("dash.compareNote")}
      </p>
    </div>
  );
}
