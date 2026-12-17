"use client";
import { useMemo, useState, type CSSProperties } from "react";
import Link from "next/link";
import {
  AlertTriangle, ArrowRight, CalendarDays, CircleSlash, ClipboardCheck, Clock, Inbox,
  PackageCheck, Search, Send, Truck,
} from "lucide-react";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import { alertsFor, inTransit, incomingFor, nearestExpiry, requestsToApprove, totalsByItem, type Alert } from "@/lib/data";
import { TODAY, antigens, itemById, locById, placeKind, transfers, type Transfer } from "@/lib/model";
import { date, monthLabel, num } from "@/lib/format";
import { delta, localDay, sameDaysLastMonth, thisMonth, within } from "@/lib/range";
import { placeRow, placesUnder } from "@/lib/dash";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { rangeText } from "./date-range-picker";
import { DashSummary } from "./dash-summary";
import { EmptyState, Qty, StatusBadge, type Tone } from "./common";
import { VVM } from "./vvm";
import { FilterMenu, Paged, optionsOf, useFilters, type FilterGroup } from "./data-table";

const alertIcon: Record<Alert["kind"], typeof AlertTriangle> = {
  stockout: CircleSlash, expiry: Clock, discrepancy: AlertTriangle, missing: ClipboardCheck, transit: Truck, request: Inbox,
};
const statusTone: Record<Transfer["status"], Tone> = { DISPATCHED: "info", RECEIVED: "success", RECEIVED_WITH_DISCREPANCY: "warning" };

/** staggered fade-up on first paint (tw-animate-css) */
const enter = "animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500";
const delay = (i: number): CSSProperties => ({ animationDelay: `${i * 60}ms` });

type Tab = "places" | "stock" | "movements" | "alerts" | "transit";

export default function DashboardScreen() {
  const { user, location, scope } = useSession();
  const { t } = useT();
  const [tabRaw, setTab] = useState<Tab | null>(null);
  const [q, setQ] = useState("");
  const { filters, setFilters, pass } = useFilters();
  // the dashboard always covers the current month so far (1st to today); there is no range to pick
  const range = useMemo(() => thisMonth(), []);
  if (!user || !location) return null;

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

  // ---------- figures for this month, compared with the same days of last month ----------
  const prev = sameDaysLastMonth(range);
  const dosesOf = (tr: Transfer) => tr.lines.reduce((s, l) => s + l.vials * itemById(l.itemId).packSize, 0);
  const itemNames = (tr: Transfer) => [...new Set(tr.lines.map((l) => itemById(l.itemId).name))].join(", ");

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
  // one value per row and filter group, so the options and the test read the same thing
  type PlaceRow = (typeof placeRows)[number];
  const placeStatus = (r: PlaceRow) => (r.out ? "out" : r.expiring ? "expiring" : "ok");
  const placeReport = (r: PlaceRow) => (r.notReported ? "missing" : "done");
  const stockStatus = (r: (typeof totals)[number]) => (r.doses === 0 ? "out" : "in");
  const direction = (tr: Transfer) => [inStores(tr.toId) && "in", inStores(tr.fromId) && "out"].filter(Boolean) as string[];
  const daysOut = (tr: Transfer) => Math.round((Date.parse(TODAY) - Date.parse(localDay(tr.dispatchedAt))) / 86_400_000);
  const age = (tr: Transfer) => (daysOut(tr) >= 3 ? "late" : "recent");

  const placeShown = placeRows.filter((r) => has(r.loc.name) && pass("status", placeStatus(r)) && pass("reporting", placeReport(r)));
  const stockRows = totals.filter((r) => has(r.item.name) && pass("status", stockStatus(r)));
  const alertRows = alerts.filter((a) => has(t(a.title, a.vars)) && pass("kind", a.kind));
  const transitRows = transit.filter((tr) => has(tr.ref, locById(tr.fromId).name, locById(tr.toId).name, itemNames(tr)) && pass("age", age(tr)));
  const moveRows = movements.filter(
    (tr) => has(tr.ref, locById(tr.fromId).name, locById(tr.toId).name, itemNames(tr)) && pass("status", tr.status) && pass("direction", direction(tr)),
  );

  const statusLabel: Record<string, string> = { out: t("stock.out"), expiring: t("dash.expiringSoon"), ok: t("dash.ok"), in: t("filter.inStock") };
  const filterGroups: Record<Tab, FilterGroup[]> = {
    places: [
      { id: "status", label: t("filter.status"), options: optionsOf(placeRows, placeStatus, (v) => statusLabel[v], ["out", "expiring", "ok"]) },
      { id: "reporting", label: t("filter.reporting"), options: optionsOf(placeRows, placeReport, (v) => (v === "missing" ? t("filter.notReported") : t("dash.allReported")), ["missing", "done"]) },
    ],
    stock: [{ id: "status", label: t("filter.status"), options: optionsOf(totals, stockStatus, (v) => statusLabel[v], ["out", "in"]) }],
    movements: [
      { id: "status", label: t("filter.status"), options: optionsOf(movements, (tr) => tr.status, (v) => t(`status.${v}`), ["DISPATCHED", "RECEIVED", "RECEIVED_WITH_DISCREPANCY"]) },
      {
        id: "direction",
        label: t("filter.direction"),
        options: (["in", "out"] as const)
          .map((d) => ({ value: d, label: t(`filter.${d}`), n: movements.filter((tr) => direction(tr).includes(d)).length }))
          .filter((o) => o.n > 0),
      },
    ],
    alerts: [
      { id: "kind", label: t("filter.kind"), options: optionsOf(alerts, (a) => a.kind, (v) => t(`filter.kind.${v}`), ["stockout", "expiry", "discrepancy", "missing", "transit", "request"]) },
    ],
    transit: [{ id: "age", label: t("filter.age"), options: optionsOf(transit, age, (v) => t(`filter.${v}`), ["late", "recent"]) }],
  };

  const tabs: { id: Tab; label: string; n?: number }[] = [
    ...(isFacility ? [] : [{ id: "places" as const, label: t("dash.places"), n: placeRows.length }]),
    { id: "stock", label: isFacility ? t("dash.stockMine") : t("dash.stockScope") },
    { id: "movements", label: t("dash.movements"), n: movements.length },
    { id: "alerts", label: t("dash.alerts"), n: alerts.length },
    { id: "transit", label: t("dash.transit"), n: transit.length },
  ];
  const FirstIcon = tasks[0]?.icon;
  return (
    <div className="space-y-6">
      {/* header: greeting and place left; the month shown right (data updates live, no refresh needed) */}
      <div className={cn(enter, "flex flex-wrap items-end justify-between gap-4")}>
        <div className="min-w-0 space-y-1">
          <h1 className="text-[28px] leading-tight font-semibold tracking-tight text-pretty">
            {hello}, {user.name.split(" ")[0]}
          </h1>
          <p className="text-sm text-muted-foreground tabular">
            {location.name}
            {location.parentId ? ` · ${locById(location.parentId).name}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex h-9 items-center gap-2 rounded-full border bg-card px-4 text-sm font-medium shadow-xs" title={rangeText(range)}>
            <CalendarDays className="size-4 text-muted-foreground" aria-hidden />
            {monthLabel(range.from.slice(0, 7))}
          </span>
          {tasks[0] && FirstIcon && (
            <Button asChild className="h-9 rounded-full px-4 shadow-sm">
              <Link href={tasks[0].href}>
                <FirstIcon aria-hidden />
                {tasks[0].cta}
              </Link>
            </Button>
          )}
        </div>
      </div>

      {/* needs you today: one line per open task, each a link to where it is done */}
      {tasks.length > 0 && (
        <section
          aria-label={t("dash.needsYou")}
          className={cn(enter, "flex flex-col gap-1 rounded-2xl border bg-card p-2 shadow-card sm:flex-row sm:items-center sm:gap-2")}
          style={delay(1)}
        >
          <p className="px-3 py-1.5 text-xs font-semibold tracking-wide whitespace-nowrap text-muted-foreground uppercase">{t("dash.needsYou")}</p>
          <ul className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:flex-wrap">
            {tasks.map((task) => {
              const Icon = task.icon;
              return (
                <li key={task.href} className="min-w-0">
                  <Link
                    href={task.href}
                    className="group flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                  >
                    <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand">
                      <Icon className="size-3.5" aria-hidden />
                    </span>
                    <span className="min-w-0 truncate">{task.text}</span>
                    <ArrowRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* one summary: stock now, then the chosen range, then the chart */}
      <section className={cn(enter, "space-y-4")} style={delay(2)}>
        <h2 className="sr-only">{t("dash.summary")}</h2>
        <DashSummary root={location} stores={stores} range={range} />
      </section>

      {/* tabbed table */}
      <section className={cn(enter, "overflow-hidden rounded-2xl border bg-card shadow-card")} style={delay(7)}>
        {/* pill tabs, same shape as the chart switcher above */}
        <div className="border-b px-4 pt-4 pb-3 sm:px-5">
          <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1" role="tablist">
            {tabs.map((tb) => (
              <button
                key={tb.id}
                type="button"
                role="tab"
                aria-selected={tab === tb.id}
                onClick={() => {
                  setTab(tb.id);
                  setFilters({});
                }}
                className={cn(
                  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                  tab === tb.id && "bg-primary font-medium text-primary-foreground hover:bg-primary hover:text-primary-foreground",
                )}
              >
                {tb.label}
                {tb.n ? (
                  <span
                    className={cn(
                      "min-w-5 rounded-full px-1.5 text-center text-[11px] font-semibold tabular transition-colors",
                      tab === tb.id ? "bg-primary-foreground/15 text-primary-foreground" : "bg-muted text-foreground/70",
                    )}
                  >
                    {tb.n}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-2">
            <div className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("cmd.search")} aria-label={t("cmd.search")} className="pl-8" />
            </div>
            <FilterMenu groups={filterGroups[tab]} value={filters} onChange={setFilters} />
          </div>
        </div>

        <div key={tab} className="animate-in fade-in duration-300">
          {tab === "places" &&
            (placeShown.length === 0 ? (
              <EmptyState icon={Search} title={t("table.noMatch")} />
            ) : (
            <Paged rows={placeShown}>{(page) => (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>{t("col.place")}</TableHead>
                  {/* one column per antigen: on hand, then used in the range — never a total across antigens */}
                  {antigens.map((a) => (
                    <TableHead key={a.id} title={t("dash.placeCellHint")}>{a.name}</TableHead>
                  ))}
                  <TableHead className="hidden md:table-cell">{t("col.expiringSoon")}</TableHead>
                  <TableHead className="hidden lg:table-cell">{t("col.reporting")}</TableHead>
                  <TableHead>{t("col.status")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.map((r) => {
                  const expiringItems = r.items.filter((i) => i.expiring > 0);
                  return (
                    <TableRow key={r.loc.id} className="h-14">
                      <TableCell>
                        <p className="font-medium" title={r.own ? t("dash.ownStore", { name: r.loc.name }) : r.loc.name}>{r.own ? t("dash.ownStore", { name: r.loc.name }) : r.loc.name}</p>
                        <p className="text-xs text-muted-foreground">{placeKind(t, r.loc)}</p>
                      </TableCell>
                      {r.items.map((i) => {
                        const change = delta(i.used, i.usedBefore);
                        return (
                          <TableCell key={i.itemId} className="tabular">
                            <p className={cn("font-medium", i.onHand === 0 && "text-destructive")}>{num(i.onHand)}</p>
                            <p className="text-xs whitespace-nowrap text-muted-foreground">
                              {t("dash.usedShort", { n: num(i.used) })}
                              {change !== null && Math.abs(change) >= 0.05 && (
                                <span className={cn("ml-1", change > 0 ? "text-success" : "text-destructive")}>
                                  {change > 0 ? "▲" : "▼"} {Math.abs(change).toFixed(0)}%
                                </span>
                              )}
                            </p>
                          </TableCell>
                        );
                      })}
                      {/* which antigens have doses close to expiry, each with its own count */}
                      <TableCell className="hidden md:table-cell">
                        {expiringItems.length === 0 ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <ul className="space-y-0.5 text-xs">
                            {expiringItems.map((i) => (
                              <li key={i.itemId} className="whitespace-nowrap text-warning">
                                {itemById(i.itemId).name} <span className="tabular">{num(i.expiring)}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </TableCell>
                      <TableCell className="hidden lg:table-cell">
                        {r.notReported ? (
                          <StatusBadge tone="warning">{t("dash.notReported", { n: r.notReported })}</StatusBadge>
                        ) : (
                          <span className="text-xs text-muted-foreground">{t("dash.allReported")}</span>
                        )}
                      </TableCell>
                      <TableCell>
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
            )}</Paged>
            ))}

          {tab === "stock" &&
            (stockRows.length === 0 ? (
              <EmptyState icon={Search} title={t("table.noMatch")} />
            ) : (
              <Paged rows={stockRows}>{(page) => (
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>{t("col.antigen")}</TableHead>
                    <TableHead className="hidden w-[32%] md:table-cell"><span className="sr-only">{t("col.share")}</span></TableHead>
                    <TableHead>{t("col.onHand")}</TableHead>
                    <TableHead>{t("col.nearestExpiry")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {page.map(({ item, doses }) => {
                    const exp = nearestExpiry(stores, item.id);
                    return (
                      <TableRow key={item.id} className="h-14">
                        <TableCell className="font-medium">{item.name}</TableCell>
                        <TableCell className="hidden md:table-cell">
                          <Progress value={(doses / max) * 100} className="h-1.5 bg-muted" aria-label={item.name} />
                        </TableCell>
                        <TableCell>
                          {doses === 0 ? <StatusBadge tone="danger">{t("stock.out")}</StatusBadge> : <Qty itemId={item.id} doses={doses} />}
                        </TableCell>
                        <TableCell>{exp ? <VVM expiry={exp} /> : <span className="text-muted-foreground">—</span>}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              )}</Paged>
            ))}

          {tab === "movements" &&
            (movements.length === 0 ? (
              <EmptyState icon={Send} title={t("dash.noMovements")} description={rangeText(range)} />
            ) : moveRows.length === 0 ? (
              <EmptyState icon={Search} title={t("table.noMatch")} />
            ) : (
              <Paged rows={moveRows}>{(page) => (
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>{t("col.from")}</TableHead>
                    <TableHead>{t("col.to")}</TableHead>
                    <TableHead>{t("col.items")}</TableHead>
                    <TableHead className="hidden sm:table-cell">{t("col.doses")}</TableHead>
                    <TableHead className="hidden md:table-cell">{t("col.dispatched")}</TableHead>
                    <TableHead>{t("col.status")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {page.map((tr) => (
                    <TableRow key={tr.id} className="h-14">
                      <TableCell className="max-w-44 truncate" title={locById(tr.fromId).name}>{locById(tr.fromId).name}</TableCell>
                      <TableCell className="max-w-44 truncate" title={locById(tr.toId).name}>{locById(tr.toId).name}</TableCell>
                      <TableCell className="max-w-56 truncate text-sm" title={itemNames(tr)}>{itemNames(tr)}</TableCell>
                      <TableCell className="hidden tabular sm:table-cell">{num(dosesOf(tr))}</TableCell>
                      <TableCell className="hidden whitespace-nowrap text-muted-foreground tabular md:table-cell">{date(localDay(tr.dispatchedAt))}</TableCell>
                      <TableCell>
                        <StatusBadge tone={statusTone[tr.status]}>{t(`status.${tr.status}`)}</StatusBadge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              )}</Paged>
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
              <Paged rows={transitRows}>{(page) => (
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead>{t("col.from")}</TableHead>
                    <TableHead>{t("col.to")}</TableHead>
                    <TableHead>{t("col.items")}</TableHead>
                    <TableHead>{t("col.sent")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {page.map((tr) => {
                    const ago = daysOut(tr);
                    return (
                      <TableRow key={tr.id} className="h-14">
                        <TableCell className="max-w-44 truncate" title={locById(tr.fromId).name}>{locById(tr.fromId).name}</TableCell>
                        <TableCell className="max-w-44 truncate" title={locById(tr.toId).name}>{locById(tr.toId).name}</TableCell>
                        <TableCell className="max-w-56 truncate text-sm" title={itemNames(tr)}>{itemNames(tr)}</TableCell>
                        <TableCell>
                          <StatusBadge tone={ago >= 3 ? "warning" : "neutral"} dot={ago >= 3}>{t("dash.daysAgo", { n: ago })}</StatusBadge>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              )}</Paged>
            ))}
        </div>
      </section>
    </div>
  );
}
