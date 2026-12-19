"use client";
// Reports R1-R4. Every number comes from the database (supabase/migrations/20261129000005_reports.sql):
// rpc_report_stock = ledger movements per place x item for the month, rpc_report_distribution = doses sent.
import { useEffect, useMemo, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabaseBrowser } from "@/lib/supabase/client";
import { itemCodeOf, itemDb, locCodeOf, locDb } from "@/lib/live";
import { errText } from "@/lib/errors";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import { TODAY, antigens, childrenOf, descendantsOf, items, locById, periods, regionId, type Item } from "@/lib/model";
import { monthLabel, num } from "@/lib/format";
import { cn, csvCell } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState, PageHeader, StatusBadge } from "./common";

type R = "r1" | "r2" | "r3" | "r4";

/** one row of rpc_report_stock, location and item as codes */
type Mv = {
  loc: string; item: string;
  opening: number; received: number; transfer_in: number; transfer_out: number; redist_in: number; redist_out: number;
  used: number; open_vial: number; waste_vvm: number; waste_expired: number; waste_other: number; adjustment: number; closing: number;
};
type Sum = Omit<Mv, "loc" | "item">;
const ZERO: Sum = { opening: 0, received: 0, transfer_in: 0, transfer_out: 0, redist_in: 0, redist_out: 0, used: 0, open_vial: 0, waste_vvm: 0, waste_expired: 0, waste_other: 0, adjustment: 0, closing: 0 };

function sumOf(rows: Mv[]): Sum {
  const s = { ...ZERO };
  for (const r of rows) for (const k of Object.keys(ZERO) as (keyof Sum)[]) s[k] += r[k];
  return s;
}

/** Received into the group from outside: receipts + net transfers (transfers inside the group cancel) + adjustments */
const netReceived = (s: Sum) => s.received + s.transfer_in - s.transfer_out + s.adjustment;

function download(name: string, rows: (string | number)[][]) {
  const csv = rows.map((r) => r.map(csvCell).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

const th = "h-10 px-3 text-right align-middle text-xs font-medium whitespace-nowrap text-muted-foreground";
const td = "px-3 py-2.5 text-right whitespace-nowrap";
const first = "sticky left-0 z-[1] bg-card text-left";
const total = "bg-brand-soft/60 font-semibold text-brand";

function ReportTable({ children }: { children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm [&_tbody_tr]:border-t [&_tbody_tr:hover]:bg-muted/40 [&_thead]:border-b">{children}</table>
    </div>
  );
}

export default function ReportsScreen() {
  const { location, can, version } = useSession();
  const { t } = useT();
  const [rep, setRep] = useState<R>("r1");
  const current = TODAY.slice(0, 7);
  const [period, setPeriod] = useState(current);

  // R1 place: Region/Admin pick a DCC (or a hospital under the region); DCC and facility see their own place
  const region = regionId();
  const pickable = location?.level === "REGION" ? childrenOf(region) : location ? [location] : [];
  const [placeId, setPlaceId] = useState(location?.level === "REGION" ? (pickable[0]?.id ?? "") : (location?.id ?? ""));
  // R3 sender: the region for region users, otherwise the user's own place
  const senderId = location?.level === "REGION" ? region : (location?.id ?? "");

  // result of the last load, tagged with what it was loaded for; a stale tag = still loading
  const loadKey = `${period}|${senderId}`;
  const [res, setRes] = useState<{ key: string; mv: Mv[]; dist: { to: string; item: string; qty: number }[]; err: string | null } | null>(null);
  const mv = res?.key === loadKey ? res.mv : null;
  const dist = res?.key === loadKey ? res.dist : [];
  const loadErr = res?.key === loadKey ? res.err : null;
  const [remarks, setRemarks] = useState<Record<string, string>>({});

  // ledger movements + distribution for the month
  useEffect(() => {
    if (!location) return;
    let alive = true;
    const sb = supabaseBrowser();
    Promise.all([
      sb.rpc("rpc_report_stock", { p_period: period }),
      senderId ? sb.rpc("rpc_report_distribution", { p_period: period, p_from: locDb(senderId) }) : Promise.resolve({ data: [], error: null }),
    ]).then(([a, b]) => {
      if (!alive) return;
      const key = `${period}|${senderId}`;
      if (a.error || b.error) {
        setRes({ key, mv: [], dist: [], err: errText(t, a.error ?? b.error) });
        return;
      }
      type Raw = Record<string, number>;
      const rows: Mv[] = (
        ((a.data ?? []) as Raw[]).flatMap((r) => {
          const loc = locCodeOf(r.location_id);
          const item = itemCodeOf(r.item_id);
          if (!loc || !item) return [];
          return [{ loc, item, ...(Object.fromEntries(Object.keys(ZERO).map((k) => [k, Number(r[k] ?? 0)])) as Sum) }];
        })
      );
      const sent = ((b.data ?? []) as Raw[]).flatMap((r) => {
        const to = locCodeOf(r.to_location_id);
        const item = itemCodeOf(r.item_id);
        return to && item ? [{ to, item, qty: Number(r.qty) }] : [];
      });
      setRes({ key, mv: rows, dist: sent, err: null });
    });
    return () => {
      alive = false;
    };
  }, [location, period, senderId, t]);

  // saved R1 remarks for the place and month
  useEffect(() => {
    if (!placeId) return;
    let alive = true;
    supabaseBrowser()
      .from("report_remarks")
      .select("item_id, remark")
      .eq("period", period)
      .eq("location_id", locDb(placeId))
      .then(({ data }) => {
        if (!alive) return;
        const next: Record<string, string> = {};
        for (const r of (data ?? []) as { item_id: number; remark: string }[]) {
          const code = itemCodeOf(r.item_id);
          if (code) next[code] = r.remark;
        }
        setRemarks(next);
      });
    return () => {
      alive = false;
    };
  }, [placeId, period, version]);

  // version: recompute after lib/live.ts refills the collections (places can be added or moved)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const groupIds = useMemo(() => (placeId ? [placeId, ...descendantsOf(placeId).map((l) => l.id)] : []), [placeId, version]);

  const r1 = useMemo(() => {
    const rows = mv ?? [];
    return antigens.map((item) => {
      const inGroup = rows.filter((r) => r.item === item.id && groupIds.includes(r.loc));
      const s = sumOf(inGroup);
      const received = netReceived(s);
      const sub = s.opening + received + s.redist_in - s.redist_out;
      const own = inGroup.filter((r) => r.loc === placeId).reduce((x, r) => x + r.closing, 0);
      return {
        item, start: s.opening, received, redIn: s.redist_in, redOut: s.redist_out, sub, used: s.used,
        openVial: s.open_vial, wVvm: s.waste_vvm, wExp: s.waste_expired, wBroken: s.waste_other,
        balance: s.closing, dcc: own, hf: s.closing - own,
      };
    });
  }, [mv, groupIds, placeId]);

  // R2: everything the user can see
  const r2 = useMemo(() => {
    const rows = mv ?? [];
    return antigens.map((item) => {
      const s = sumOf(rows.filter((r) => r.item === item.id));
      const wasted = s.open_vial + s.waste_vvm + s.waste_expired + s.waste_other;
      return { item, start: s.opening, received: netReceived(s) + s.redist_in - s.redist_out, used: s.used, wasted, balance: s.closing };
    });
  }, [mv]);

  const r3Places = senderId ? childrenOf(senderId) : [];
  const r3 = r3Places
    .map((d) => ({ d, v: antigens.map((a) => dist.filter((x) => x.to === d.id && x.item === a.id).reduce((s, x) => s + x.qty, 0)) }))
    .filter((x) => x.d.active || x.v.some((n) => n > 0));

  // R4: supplies (accessories) in the whole scope
  const r4 = useMemo(() => {
    const rows = mv ?? [];
    return items
      .filter((i) => i.type === "ACCESSORY")
      .map((it: Item) => {
        const s = sumOf(rows.filter((r) => r.item === it.id));
        const received = netReceived(s) + s.redist_in - s.redist_out;
        const used = s.used + s.open_vial + s.waste_vvm + s.waste_expired + s.waste_other;
        return { it, start: s.opening, received, used, closing: s.closing };
      });
  }, [mv]);

  if (!location) return null;

  const monthList = periods.some((p) => p.period === current) ? periods : [{ period: current, status: "OPEN" as const }, ...periods];
  const status = monthList.find((p) => p.period === period)?.status ?? "OPEN";
  const placeName = placeId ? locById(placeId).name : "";
  const scopeName = location.name;
  const loading = mv === null;
  const head = [t("col.vaccine"), t("r1.start"), t("r1.received"), t("r1.redIn"), t("r1.redOut"), t("r1.sub"), t("r1.used"), t("r1.openVial"), t("r1.vvm"), t("r1.exp"), t("r1.broken"), t("r1.balance"), t("r1.dcc"), t("r1.hf"), t("r1.perVial"), t("r1.vials"), t("r1.remark")];

  async function saveRemark(itemId: string, text: string) {
    const { error } = await supabaseBrowser().rpc("rpc_remark_save", {
      p_location: locDb(placeId), p_item: itemDb(itemId), p_period: period, p_remark: text,
    });
    if (error) toast.error(errText(t, error));
    else toast.success(t("rep.remarkSaved"));
  }

  function exportCsv() {
    if (rep === "r1") download(`R1-${placeName}-${period}.csv`, [head, ...r1.map((r) => [r.item.name, r.start, r.received, r.redIn, r.redOut, r.sub, r.used, r.openVial, r.wVvm, r.wExp, r.wBroken, r.balance, r.dcc, r.hf, r.item.packSize, Math.floor(r.balance / r.item.packSize), remarks[r.item.id] ?? ""])]);
    if (rep === "r2") download(`R2-${scopeName}-${period}.csv`, [[t("col.vaccine"), t("r1.start"), t("r1.received"), t("r1.used"), t("r1.wastage"), t("r1.balance")], ...r2.map((r) => [r.item.name, r.start, r.received, r.used, r.wasted, r.balance])]);
    if (rep === "r3") download(`R3-distribution-${period}.csv`, [[t("col.dcc"), ...antigens.map((a) => a.name)], ...r3.map((x) => [x.d.name, ...x.v])]);
    if (rep === "r4") download(`R4-logistics-${period}.csv`, [[t("col.item"), t("r1.start"), t("r1.received"), t("r1.used"), t("r1.balance")], ...r4.map((l) => [l.it.name, l.start, l.received, l.used, l.closing])]);
    toast.success(t("rep.exported"));
  }

  const body = (rows: number, node: React.ReactNode, cols: number) =>
    loading ? (
      <tr><td colSpan={cols} className="py-10 text-center text-muted-foreground"><Loader2 className="mx-auto size-5 animate-spin" /></td></tr>
    ) : rows === 0 ? (
      <tr><td colSpan={cols}><EmptyState title={t("rep.empty")} /></td></tr>
    ) : (
      node
    );

  return (
    <div>
      <PageHeader
        title={t("rep.title")}
        description={t("rep.sub")}
        actions={can("report.export") ? <Button variant="outline" onClick={exportCsv} disabled={loading}><Download /> {t("rep.export")}</Button> : undefined}
      />
      {loadErr && <p className="mb-4 text-sm text-destructive">{loadErr}</p>}
      <Tabs value={rep} onValueChange={(v) => setRep(v as R)}>
        <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <TabsList className="grid w-full grid-cols-2 group-data-[orientation=horizontal]/tabs:h-auto sm:inline-flex sm:w-fit sm:group-data-[orientation=horizontal]/tabs:h-9">
              <TabsTrigger value="r1">{t("rep.r1")}</TabsTrigger>
              <TabsTrigger value="r2">{t("rep.r2")}</TabsTrigger>
              <TabsTrigger value="r3">{t("rep.r3")}</TabsTrigger>
              <TabsTrigger value="r4">{t("rep.r4")}</TabsTrigger>
            </TabsList>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={period} onValueChange={setPeriod}>
              <SelectTrigger className="w-36" aria-label={t("rep.month")}><SelectValue /></SelectTrigger>
              <SelectContent>{monthList.map((p) => <SelectItem key={p.period} value={p.period}>{monthLabel(p.period)}</SelectItem>)}</SelectContent>
            </Select>
            {rep === "r1" && (
              <Select value={placeId} onValueChange={setPlaceId} disabled={pickable.length < 2}>
                <SelectTrigger className="w-48" aria-label={t("col.dcc")}><SelectValue /></SelectTrigger>
                <SelectContent>{pickable.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}</SelectContent>
              </Select>
            )}
            {status === "OPEN" ? <StatusBadge tone="warning">{t("rep.open")}</StatusBadge> : <StatusBadge tone="success">{t("rep.closed")}</StatusBadge>}
          </div>
        </div>

        <TabsContent value="r1">
          <Card className="gap-0 py-0">
            <CardHeader className="border-b py-4">
              <CardTitle>{t("rep.r1Title", { place: placeName, month: monthLabel(period) })}</CardTitle>
              <CardDescription>{t("rep.r1Sub")}</CardDescription>
            </CardHeader>
            <ReportTable>
              <thead>
                <tr>
                  <th className={cn(th, first, "pl-6")} rowSpan={2}>{head[0]}</th>
                  {head.slice(1, 7).map((h) => <th key={h} className={th} rowSpan={2}>{h}</th>)}
                  <th className={cn(th, "h-8 border-b text-center")} colSpan={4}>{t("r1.wastage")}</th>
                  {head.slice(11, 16).map((h) => <th key={h} className={th} rowSpan={2}>{h}</th>)}
                  <th className={cn(th, "pr-6 text-left")} rowSpan={2}>{head[16]}</th>
                </tr>
                <tr>{head.slice(7, 11).map((h) => <th key={h} className={cn(th, "h-8")}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {body(r1.length, r1.map((r) => (
                  <tr key={r.item.id}>
                    <td className={cn(td, first, "pl-6 font-medium")}>{r.item.name}</td>
                    {[r.start, r.received, r.redIn, r.redOut].map((v, i) => <td key={i} className={cn(td, v === 0 && "text-muted-foreground")}>{num(v)}</td>)}
                    <td className={cn(td, "font-medium")}>{num(r.sub)}</td>
                    <td className={td}>{num(r.used)}</td>
                    {[r.openVial, r.wVvm, r.wExp, r.wBroken].map((v, i) => <td key={i} className={cn(td, v === 0 ? "text-muted-foreground" : "text-warning")}>{num(v)}</td>)}
                    <td className={cn(td, total)}>{num(r.balance)}</td>
                    <td className={td}>{num(r.dcc)}</td>
                    <td className={td}>{num(r.hf)}</td>
                    <td className={cn(td, "text-muted-foreground")}>{r.item.packSize}</td>
                    <td className={td}>{num(Math.floor(r.balance / r.item.packSize))}</td>
                    <td className="py-1.5 pr-6 pl-3">
                      <Input
                        value={remarks[r.item.id] ?? ""}
                        onChange={(e) => setRemarks((x) => ({ ...x, [r.item.id]: e.target.value }))}
                        onBlur={(e) => void saveRemark(r.item.id, e.target.value)}
                        disabled={status !== "OPEN"}
                        aria-label={`${t("r1.remark")} ${r.item.name}`}
                        className="h-8 w-44 border-transparent bg-transparent shadow-none hover:border-input focus-visible:border-ring"
                      />
                    </td>
                  </tr>
                )), head.length)}
              </tbody>
            </ReportTable>
            <p className="border-t px-6 py-3 text-xs text-muted-foreground">{t("rep.r1Note")}</p>
          </Card>
        </TabsContent>

        <TabsContent value="r2">
          <Card className="gap-0 py-0">
            <CardHeader className="border-b py-4">
              <CardTitle>{t("rep.r2Title", { place: scopeName, month: monthLabel(period) })}</CardTitle>
              <CardDescription>{t("rep.r2Sub")}</CardDescription>
            </CardHeader>
            <ReportTable>
              <thead>
                <tr>
                  <th className={cn(th, first, "pl-6")}>{t("col.vaccine")}</th>
                  {[t("r1.start"), t("r1.received"), t("r1.used"), t("r1.wastage"), t("rep.wastePct")].map((h) => <th key={h} className={th}>{h}</th>)}
                  <th className={cn(th, "pr-6")}>{t("r1.balance")}</th>
                </tr>
              </thead>
              <tbody>
                {body(r2.length, r2.map((r) => {
                  const pct = r.used + r.wasted > 0 ? (r.wasted / (r.used + r.wasted)) * 100 : 0;
                  return (
                    <tr key={r.item.id}>
                      <td className={cn(td, first, "pl-6 font-medium")}>{r.item.name}</td>
                      <td className={td}>{num(r.start)}</td>
                      <td className={td}>{num(r.received)}</td>
                      <td className={td}>{num(r.used)}</td>
                      <td className={td}>{num(r.wasted)}</td>
                      <td className={cn(td, pct > 10 && "font-medium text-warning")}>{pct.toFixed(1)}%</td>
                      <td className={cn(td, total, "pr-6")}>{num(r.balance)}</td>
                    </tr>
                  );
                }), 7)}
              </tbody>
            </ReportTable>
          </Card>
        </TabsContent>

        <TabsContent value="r3">
          <Card className="gap-0 py-0">
            <CardHeader className="border-b py-4">
              <CardTitle>{t("rep.r3Title", { month: monthLabel(period) })}</CardTitle>
              <CardDescription>{t("rep.r3Sub")}</CardDescription>
            </CardHeader>
            <ReportTable>
              <thead>
                <tr>
                  <th className={cn(th, first, "pl-6")}>{t("col.dcc")}</th>
                  {antigens.map((a, i) => <th key={a.id} className={cn(th, i === antigens.length - 1 && "pr-6")}>{a.name}</th>)}
                </tr>
              </thead>
              <tbody>
                {body(r3.length, <>
                  {r3.map(({ d, v }) => (
                    <tr key={d.id}>
                      <td className={cn(td, first, "pl-6 font-medium")}>{d.name}</td>
                      {v.map((x, j) => <td key={j} className={cn(td, x === 0 && "text-muted-foreground", j === v.length - 1 && "pr-6")}>{num(x)}</td>)}
                    </tr>
                  ))}
                  <tr className="bg-muted/50 font-semibold">
                    <td className={cn(td, first, "bg-muted pl-6")}>{t("dist.total")}</td>
                    {antigens.map((a, j) => <td key={a.id} className={cn(td, j === antigens.length - 1 && "pr-6")}>{num(r3.reduce((s, x) => s + x.v[j], 0))}</td>)}
                  </tr>
                </>, antigens.length + 1)}
              </tbody>
            </ReportTable>
          </Card>
        </TabsContent>

        <TabsContent value="r4">
          <Card className="gap-0 py-0">
            <CardHeader className="border-b py-4">
              <CardTitle>{t("rep.r4Title", { month: monthLabel(period) })}</CardTitle>
              <CardDescription>{t("rep.r4Sub")}</CardDescription>
            </CardHeader>
            <ReportTable>
              <thead>
                <tr>
                  <th className={cn(th, first, "pl-6")}>{t("col.item")}</th>
                  {[t("r1.start"), t("r1.received"), t("r1.used")].map((h) => <th key={h} className={th}>{h}</th>)}
                  <th className={cn(th, "pr-6")}>{t("r1.balance")}</th>
                </tr>
              </thead>
              <tbody>
                {body(r4.length, r4.map((l) => (
                  <tr key={l.it.id}>
                    <td className={cn(td, first, "pl-6 font-medium")}>{l.it.name}</td>
                    <td className={td}>{num(l.start)}</td>
                    <td className={td}>{num(l.received)}</td>
                    <td className={td}>{num(l.used)}</td>
                    <td className={cn(td, total, "pr-6")}>{num(l.closing)}</td>
                  </tr>
                )), 5)}
              </tbody>
            </ReportTable>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
