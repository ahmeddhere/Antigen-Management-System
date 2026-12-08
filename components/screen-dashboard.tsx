"use client";
import { useMemo, useState, type CSSProperties } from "react";
import Link from "next/link";
import {
  AlertTriangle, ArrowRight, CircleSlash, ClipboardCheck, Clock, Inbox,
  PackageCheck, RefreshCw, Search, Send, SlidersHorizontal, Truck,
} from "lucide-react";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import { useStored } from "@/lib/store";
import { alertsFor, inTransit, incomingFor, nearestExpiry, requestsToApprove, totalsByItem, type Alert } from "@/lib/data";
import { TODAY, itemById, locById, placeKind, transfers, type Transfer } from "@/lib/model";
import { date, num } from "@/lib/format";
import { daysIn, delta, localDay, parseRange, previousRange, within, type DateRange } from "@/lib/range";
import { placeRow, placesUnder } from "@/lib/dash";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DateRangePicker, rangeText } from "./date-range-picker";
import { DashSummary } from "./dash-summary";
import { EmptyState, Qty, StatusBadge, type Tone } from "./common";
import { VVM } from "./vvm";

const alertIcon: Record<Alert["kind"], typeof AlertTriangle> = {
  stockout: CircleSlash, expiry: Clock, discrepancy: AlertTriangle, missing: ClipboardCheck, transit: Truck, request: Inbox,
};
const statusTone: Record<Transfer["status"], Tone> = { DISPATCHED: "info", RECEIVED: "success", RECEIVED_WITH_DISCREPANCY: "warning" };

/** staggered fade-up on first paint (tw-animate-css) */
const enter = "animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500";
const delay = (i: number): CSSProperties => ({ animationDelay: `${i * 60}ms` });

type Tab = "places" | "stock" | "movements" | "alerts" | "transit";

export default function DashboardScreen() {
  const { user, location, scope, reload } = useSession();
  const { t } = useT();
  const [tabRaw, setTab] = useState<Tab | null>(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(() => new Date());
  const [rawRange, , writeRange] = useStored("epi.dashRange");
  const range = useMemo(() => parseRange(rawRange), [rawRange]);
  if (!user || !location) return null;

  const setRange = (r: DateRange) => writeRange(JSON.stringify(r.preset === "custom" ? r : { preset: r.preset }));
  async function refresh() {
    setBusy(true);
    try {
      await reload();
      setUpdatedAt(new Date());
    } finally {
      setBusy(false);
    }
  }

  const isFacility = location.level === "FACILITY";
  // overview of every place in view: a facility sees its own store, a DCC or the region every store under it
  const stores = isFacility ? [location.id] : scope;
  const storeSet = new Set(stores);
  const tab: Tab = tabRaw ?? (isFacility ? "stock" : "places");
  const inStores = (id: string) => stores.includes(id);
  const totals = totalsByItem(stores).filter((r) => r.item.type === "ANTIGEN");
  const max = Math.max(...totals.map((r) => r.doses), 1);
  const incoming = incomingFor(location.id);
  const approvals = requestsToApprove(location.id);
  const alerts = alertsFor(location, stores);
  const transit = inTransit(stores);
  const hour = new Date().getHours();
  const hello = hour < 12 ? t("dash.morning") : hour < 17 ? t("dash.afternoon") : t("dash.evening");

  // ---------- figures for the chosen range ----------
  const prev = previousRange(range);
  const days = daysIn(range);
  const dosesOf = (tr: Transfer) => tr.lines.reduce((s, l) => s + l.vials * itemById(l.itemId).packSize, 0);

  // one row per place directly under this one (plus its own store), worst first
  const placeRows = isFacility
    ? []
    : placesUnder(location, storeSet)
        .map((p) => placeRow(p, range, prev))
        .sort((x, y) => y.out - x.out || y.notReported - x.notReported || y.expiring - x.expiring || x.loc.name.localeCompare(y.loc.name));

  const tasks = [
    isFacility && { icon: ClipboardCheck, text: t("dash.task.usage"), href: "/usage", cta: t("dash.task.usageCta") },
    incoming.length > 0 && { icon: PackageCheck, text: t("dash.task.incoming", { n: incoming.length }), href: "/transfers?tab=incoming", cta: t("dash.task.incomingCta") },
    approvals.length > 0 && { icon: Inbox, text: t("dash.task.approve", { n: approvals.length }), href: "/transfers?tab=requests", cta: t("dash.task.approveCta") },
  ].filter(Boolean) as { icon: typeof Inbox; text: string; href: string; cta: string }[];

  // ---------- table ----------
  const movements = transfers
    .filter((tr) => (inStores(tr.fromId) || inStores(tr.toId)) && within(localDay(tr.dispatchedAt), range))
    .sort((a, b) => b.dispatchedAt.localeCompare(a.dispatchedAt));
  const needle = q.trim().toLowerCase();
  const has = (...s: string[]) => !needle || s.some((x) => x.toLowerCase().includes(needle));
  const stockRows = totals.filter(({ item }) => has(item.name));
  const alertRows = alerts.filter((a) => has(t(a.title, a.vars)));
  const transitRows = transit.filter((tr) => has(tr.ref, locById(tr.fromId).name, locById(tr.toId).name));
  const moveRows = movements.filter((tr) => has(tr.ref, locById(tr.fromId).name, locById(tr.toId).name));

  const tabs: { id: Tab; label: string; n?: number }[] = [
    ...(isFacility ? [] : [{ id: "places" as const, label: t("dash.places"), n: placeRows.length }]),
    { id: "stock", label: isFacility ? t("dash.stockMine") : t("dash.stockScope") },
    { id: "movements", label: t("dash.movements"), n: movements.length },
    { id: "alerts", label: t("dash.alerts"), n: alerts.length },
    { id: "transit", label: t("dash.transit"), n: transit.length },
  ];
  const FirstIcon = tasks[0]?.icon;
  const time = updatedAt.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Mogadishu" });
  return (
    <div className="space-y-5">
      {/* header: title left; live status, refresh and the range picker right */}
      <div className={cn(enter, "flex flex-wrap items-end justify-between gap-3")}>
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">
            {hello}, {user.name.split(" ")[0]}
          </p>
          <h1 className="mt-0.5 text-2xl font-semibold tracking-tight">{t("dash.overview")}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            <span>
              {location.name}
              {location.parentId ? ` · ${locById(location.parentId).name}` : ""}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border bg-card px-2 py-0.5 text-xs">
              <span className="relative flex size-1.5">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
                <span className="relative inline-flex size-1.5 rounded-full bg-success" />
              </span>
              {t("dash.live")} · {t("dash.updated", { time })}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="icon" className="size-9 rounded-lg" onClick={refresh} disabled={busy} aria-label={t("dash.refresh")} title={t("dash.refresh")}>
            <RefreshCw className={cn(busy && "animate-spin")} />
          </Button>
          <DateRangePicker value={range} onChange={setRange} />
          {tasks[0] && FirstIcon && (
            <Button asChild className="h-9 rounded-lg shadow-sm">
              <Link href={tasks[0].href}>
                <FirstIcon aria-hidden />
                {tasks[0].cta}
              </Link>
            </Button>
          )}
        </div>
      </div>

      {tasks.length > 0 && (
        <div className={cn(enter, "overflow-hidden rounded-xl border border-primary/20 bg-card shadow-card")} style={delay(1)}>
          {tasks.map((task, i) => {
            const Icon = task.icon;
            return (
              <div key={i} className={cn("flex flex-wrap items-center gap-3 px-4 py-2.5", i > 0 && "border-t")}>
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                  <Icon className="size-4" aria-hidden />
                </span>
                <p className="min-w-0 flex-1 text-sm">{task.text}</p>
                {i > 0 && (
                  <Button asChild size="sm" variant="outline">
                    <Link href={task.href}>{task.cta}</Link>
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* one summary: stock now, then the chosen range, then the chart */}
      <section className={cn(enter, "space-y-3")} style={delay(2)}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <h2 className="flex items-center gap-2 font-semibold tracking-tight">
            {t("dash.summary")}
            {!isFacility && (
              <span className="rounded-full border bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular">
                {location.name} · {placeRows.length} {t("dash.places").toLowerCase()}
              </span>
            )}
          </h2>
          <span className="text-xs text-muted-foreground tabular">{rangeText(range)} · {t("range.days", { n: days })}</span>
        </div>

        <DashSummary root={location} stores={stores} range={range} />
      </section>

      {/* tabbed table */}
      <section className={cn(enter, "overflow-hidden rounded-xl border bg-card shadow-card")} style={delay(7)}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 pt-2 sm:px-5">
          <div className="-mb-px flex gap-5 overflow-x-auto" role="tablist">
            {tabs.map((tb) => (
              <button
                key={tb.id}
                type="button"
                role="tab"
                aria-selected={tab === tb.id}
                onClick={() => setTab(tb.id)}
                className={cn(
                  "inline-flex items-center gap-1.5 border-b-2 border-transparent py-3 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground",
                  tab === tb.id && "border-primary font-medium text-foreground",
                )}
              >
                {tb.label}
                {tb.n ? (
                  <span className={cn("rounded-full px-1.5 text-[11px] font-medium tabular transition-colors", tab === tb.id ? "bg-primary/10 text-primary" : "bg-muted")}>{tb.n}</span>
                ) : null}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 pb-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("cmd.search")} aria-label={t("cmd.search")} className="h-8 w-44 pl-8 sm:w-56" />
            </div>
            <Button asChild variant="outline" size="sm" className="h-8">
              <Link href={tab === "transit" || tab === "movements" ? "/transfers" : "/stock"}>
                <SlidersHorizontal aria-hidden />
                {tab === "transit" || tab === "movements" ? t("nav.transfers") : t("dash.openStock")}
              </Link>
            </Button>
          </div>
        </div>

        <div key={tab} className="animate-in fade-in duration-300">
          {tab === "places" && (
            <Table>
              <TableHeader className="bg-muted/50">
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-5">{t("col.place")}</TableHead>
                  <TableHead className="text-right">{t("col.onHand")}</TableHead>
                  <TableHead className="hidden text-right md:table-cell">{t("col.expiringSoon")}</TableHead>
                  <TableHead className="text-right">{t("col.usedRange")}</TableHead>
                  <TableHead className="hidden lg:table-cell">{t("col.reporting")}</TableHead>
                  <TableHead className="pr-5 text-right">{t("col.status")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {placeRows.filter((r) => has(r.loc.name)).map((r) => {
                  const change = delta(r.used, r.usedBefore);
                  return (
                    <TableRow key={r.loc.id} className="h-14">
                      <TableCell className="pl-5">
                        <p className="font-medium">{r.own ? t("dash.ownStore", { name: r.loc.name }) : r.loc.name}</p>
                        <p className="text-xs text-muted-foreground">{placeKind(t, r.loc)}</p>
                      </TableCell>
                      <TableCell className="text-right font-medium tabular">{num(r.onHand)}</TableCell>
                      <TableCell className={cn("hidden text-right tabular md:table-cell", r.expiring ? "text-warning" : "text-muted-foreground")}>{r.expiring ? num(r.expiring) : "—"}</TableCell>
                      <TableCell className="text-right tabular">
                        <span className="font-medium">{num(r.used)}</span>
                        {change !== null && Math.abs(change) >= 0.05 && (
                          <span className={cn("ml-1.5 text-xs", change > 0 ? "text-success" : "text-destructive")}>
                            {change > 0 ? "▲" : "▼"} {Math.abs(change).toFixed(0)}%
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="hidden lg:table-cell">
                        {r.notReported ? (
                          <StatusBadge tone="warning">{t("dash.notReported", { n: r.notReported })}</StatusBadge>
                        ) : (
                          <span className="text-xs text-muted-foreground">{t("dash.allReported")}</span>
                        )}
                      </TableCell>
                      <TableCell className="pr-5 text-right">
                        {r.out ? (
                          <StatusBadge tone="danger">{t("dash.outN", { n: r.out })}</StatusBadge>
                        ) : r.expiring ? (
                          <StatusBadge tone="warning">{t("dash.expiringSoon")}</StatusBadge>
                        ) : (
                          <StatusBadge tone="success">{t("dash.ok")}</StatusBadge>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}

          {tab === "stock" &&
            (stockRows.length === 0 ? (
              <EmptyState icon={Search} title={t("table.noMatch")} />
            ) : (
              <Table>
                <TableHeader className="bg-muted/50">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-5">{t("col.antigen")}</TableHead>
                    <TableHead className="hidden w-[32%] md:table-cell"><span className="sr-only">{t("col.share")}</span></TableHead>
                    <TableHead className="text-right">{t("col.onHand")}</TableHead>
                    <TableHead className="pr-5">{t("col.nearestExpiry")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {stockRows.map(({ item, doses }) => {
                    const exp = nearestExpiry(stores, item.id);
                    return (
                      <TableRow key={item.id} className="h-14">
                        <TableCell className="pl-5 font-medium">{item.name}</TableCell>
                        <TableCell className="hidden md:table-cell">
                          <Progress value={(doses / max) * 100} className="h-1.5 bg-muted" aria-label={item.name} />
                        </TableCell>
                        <TableCell className="text-right">
                          {doses === 0 ? <StatusBadge tone="danger">{t("stock.out")}</StatusBadge> : <Qty itemId={item.id} doses={doses} />}
                        </TableCell>
                        <TableCell className="pr-5">{exp ? <VVM expiry={exp} /> : <span className="text-muted-foreground">—</span>}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            ))}

          {tab === "movements" &&
            (movements.length === 0 ? (
              <EmptyState icon={Send} title={t("dash.noMovements")} description={rangeText(range)} />
            ) : moveRows.length === 0 ? (
              <EmptyState icon={Search} title={t("table.noMatch")} />
            ) : (
              <Table>
                <TableHeader className="bg-muted/50">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-5">{t("col.ref")}</TableHead>
                    <TableHead>{t("col.route")}</TableHead>
                    <TableHead className="hidden text-right sm:table-cell">{t("col.doses")}</TableHead>
                    <TableHead className="hidden md:table-cell">{t("col.dispatched")}</TableHead>
                    <TableHead className="pr-5 text-right">{t("col.status")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {moveRows.map((tr) => (
                    <TableRow key={tr.id} className="h-14">
                      <TableCell className="pl-5 font-medium whitespace-nowrap">{tr.ref}</TableCell>
                      <TableCell className="text-muted-foreground">
                        <span className="text-foreground">{locById(tr.fromId).name}</span> → <span className="text-foreground">{locById(tr.toId).name}</span>
                      </TableCell>
                      <TableCell className="hidden text-right tabular sm:table-cell">{num(dosesOf(tr))}</TableCell>
                      <TableCell className="hidden whitespace-nowrap text-muted-foreground tabular md:table-cell">{date(localDay(tr.dispatchedAt))}</TableCell>
                      <TableCell className="pr-5 text-right">
                        <StatusBadge tone={statusTone[tr.status]}>{t(`status.${tr.status}`)}</StatusBadge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ))}

          {tab === "alerts" &&
            (alerts.length === 0 ? (
              <EmptyState icon={PackageCheck} title={t("dash.noAlerts")} />
            ) : alertRows.length === 0 ? (
              <EmptyState icon={Search} title={t("table.noMatch")} />
            ) : (
              <ul className="divide-y">
                {alertRows.map((a, i) => {
                  const Icon = alertIcon[a.kind];
                  return (
                    <li key={i}>
                      <Link href={a.href} className="group flex items-center gap-3 px-5 py-3.5 transition-colors hover:bg-muted/40">
                        <span
                          className={cn(
                            "grid size-8 shrink-0 place-items-center rounded-lg",
                            a.tone === "red" ? "bg-destructive-soft text-destructive" : a.tone === "amber" ? "bg-warning-soft text-warning" : "bg-info-soft text-info",
                          )}
                        >
                          <Icon className="size-4" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1 text-sm leading-snug">{t(a.title, a.vars)}</span>
                        <ArrowRight className="size-4 shrink-0 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" aria-hidden />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            ))}

          {tab === "transit" &&
            (transit.length === 0 ? (
              <EmptyState icon={Truck} title={t("dash.noTransit")} />
            ) : transitRows.length === 0 ? (
              <EmptyState icon={Search} title={t("table.noMatch")} />
            ) : (
              <Table>
                <TableHeader className="bg-muted/50">
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="pl-5">{t("col.ref")}</TableHead>
                    <TableHead>{t("col.route")}</TableHead>
                    <TableHead className="pr-5 text-right">{t("col.sent")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {transitRows.map((tr) => {
                    const ago = Math.round((Date.parse(TODAY) - Date.parse(localDay(tr.dispatchedAt))) / 86_400_000);
                    return (
                      <TableRow key={tr.id} className="h-14">
                        <TableCell className="pl-5 font-medium whitespace-nowrap">{tr.ref}</TableCell>
                        <TableCell className="text-muted-foreground">
                          <span className="text-foreground">{locById(tr.fromId).name}</span> → <span className="text-foreground">{locById(tr.toId).name}</span>
                        </TableCell>
                        <TableCell className="pr-5 text-right">
                          <StatusBadge tone={ago >= 3 ? "warning" : "neutral"} dot={ago >= 3}>{t("dash.daysAgo", { n: ago })}</StatusBadge>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            ))}
        </div>
      </section>
    </div>
  );
}
