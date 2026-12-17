"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarClock, Check, CheckCircle2, ClipboardList, CloudOff, Loader2, Lock, Pencil, Plus, Save, Trash2 } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { itemDb, locDb } from "@/lib/live";
import { errText, thrownText } from "@/lib/errors";
import { toast } from "sonner";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import { lotsOf } from "@/lib/data";
import { readStored, useOnline, writeStored } from "@/lib/store";
import { TODAY, childrenOf, facilitiesMissingUsage, followTotals, isTiedDiluent, itemById, items, locById, type Item, type Location } from "@/lib/model";
import { date, num } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { EmptyState, PageHeader, StatusBadge, toCount } from "./common";
import { FilterMenu, Paged, optionsOf, useFilters, type FilterGroup } from "./data-table";

/** fx = 1: on a line that follows the vaccines, "used" was typed by hand instead of the suggested number */
type Row = { good: number; openVial: number; vvm: number; expired: number; broken: number; fx?: number };
const blank: Row = { good: 0, openVial: 0, vvm: 0, expired: 0, broken: 0 };
const WASTE: (keyof Row)[] = ["openVial", "vvm", "expired", "broken"];

export default function UsageScreen() {
  const { location, can } = useSession();
  const { t } = useT();
  if (!location) return null;
  if (location.level === "FACILITY") return <UsageForm facility={location} />;
  // a DCC also uses vaccines from its own store and enters that usage every day
  const own = location.level === "DCC" && can("usage.create");

  return (
    <div>
      <PageHeader title={t("use.titleDcc")} description={t("use.subDcc", { date: date(TODAY) })} />
      <Tabs defaultValue={own ? "mine" : "today"}>
        <TabsList className="mb-5">
          {own && <TabsTrigger value="mine">{t("use.tabMine")}</TabsTrigger>}
          <TabsTrigger value="today">{t("use.tabToday")}</TabsTrigger>
          <TabsTrigger value="late">{t("use.tabLate")}</TabsTrigger>
        </TabsList>
        {own && <TabsContent value="mine"><UsageForm facility={location} embedded /></TabsContent>}
        <TabsContent value="today"><TodayAcross root={location} /></TabsContent>
        <TabsContent value="late"><LateEntry dcc={location} /></TabsContent>
      </Tabs>
    </div>
  );
}

function TodayAcross({ root }: { root: Location }) {
  const { t } = useT();
  const facilities = (root.level === "REGION" ? childrenOf(root.id).flatMap((c) => (c.level === "DCC" ? childrenOf(c.id) : [c])) : childrenOf(root.id)).filter(
    (f) => f.level === "FACILITY" && f.active,
  );
  const { filters, setFilters, pass } = useFilters();
  const missing = facilities.filter((f) => facilitiesMissingUsage.includes(f.id));
  const done = facilities.length - missing.length;
  const statusOf = (f: Location) => (missing.includes(f) ? "missing" : "entered");
  const shown = [...missing, ...facilities.filter((f) => !missing.includes(f))].filter((f) => pass("status", statusOf(f)) && pass("dcc", f.parentId ?? ""));
  const groups: FilterGroup[] = [
    { id: "status", label: t("filter.status"), options: optionsOf(facilities, statusOf, (v) => t(`use.${v}`), ["missing", "entered"]) },
    { id: "dcc", label: t("col.dcc"), options: optionsOf(facilities, (f) => f.parentId ?? "", (v) => locById(v).name) },
  ];
  return (
    <Card className="gap-0 pb-0">
      <CardHeader className="border-b pb-5">
        <CardTitle>{t("use.acrossTitle")}</CardTitle>
        <CardDescription>{t("use.acrossSub", { done, total: facilities.length })}</CardDescription>
        <CardAction>
          <FilterMenu groups={groups} value={filters} onChange={setFilters} />
        </CardAction>
        <Progress value={(done / Math.max(facilities.length, 1)) * 100} className="mt-3 h-1.5" aria-label={t("use.acrossTitle")} />
      </CardHeader>
      {shown.length === 0 ? (
        <EmptyState title={t("table.noMatch")} />
      ) : (
      <Paged rows={shown}>{(page) => (
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>{t("col.facility")}</TableHead>
            <TableHead>{t("col.dcc")}</TableHead>
            <TableHead>{t("col.status")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {page.map((f) => {
            const m = missing.includes(f);
            return (
              <TableRow key={f.id}>
                <TableCell className="font-medium">{f.name}</TableCell>
                <TableCell className="text-muted-foreground">{locById(f.parentId!).name}</TableCell>
                <TableCell>{m ? <StatusBadge tone="warning">{t("use.missing")}</StatusBadge> : <StatusBadge tone="success">{t("use.entered")}</StatusBadge>}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      )}</Paged>
      )}
    </Card>
  );
}

function LateEntry({ dcc }: { dcc: Location }) {
  const { t } = useT();
  const { can, version: dataVersion } = useSession();
  const facilities = childrenOf(dcc.id).filter((f) => f.level === "FACILITY" && f.active);
  const [fid, setFid] = useState(facilities.length === 1 ? facilities[0].id : "");
  const [day, setDay] = useState("");
  // today and the 30 days before it (Mogadishu), newest first
  const allDays = useMemo(() => {
    const base = Date.parse(TODAY);
    return Array.from({ length: 31 }, (_, i) => new Date(base - i * 86_400_000).toISOString().slice(0, 10));
  }, []);
  // months already closed: the database rejects usage in them, so they are not offered
  const [closed, setClosed] = useState<string[] | null>(null);
  // days that already have usage for the chosen facility
  const [entered, setEntered] = useState<Set<string> | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let alive = true;
    supabaseBrowser()
      .from("periods")
      .select("period")
      .eq("status", "CLOSED")
      .then(({ data, error }) => {
        if (!alive) return;
        if (error) toast.error(errText(t, error));
        setClosed((data ?? []).map((p) => p.period as string));
      });
    return () => {
      alive = false;
    };
    // dataVersion: a month closed or reopened elsewhere arrives with the next data reload
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataVersion]);

  const days = useMemo(() => (closed ? allDays.filter((d) => !closed.includes(d.slice(0, 7))) : []), [allDays, closed]);

  useEffect(() => {
    if (!fid || !days.length) return;
    let alive = true;
    supabaseBrowser()
      .from("stock_transactions")
      .select("tran_date")
      .eq("type", "USAGE")
      .eq("from_location_id", locDb(fid))
      .gte("tran_date", days[days.length - 1])
      .lte("tran_date", TODAY)
      .neq("status", "CANCELLED")
      .then(({ data, error }) => {
        if (!alive) return;
        if (error) toast.error(errText(t, error));
        const set = new Set((data ?? []).map((r) => String(r.tran_date).slice(0, 10)));
        setEntered(set);
        // jump to the newest missed day, unless one is already picked
        setDay((cur) => cur || days.find((d) => !set.has(d)) || "");
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fid, days, version, dataVersion]);

  if (!can("usage.late_entry")) return <Card><EmptyState icon={Lock} title={t("use.lateNoPerm")} /></Card>;
  if (!facilities.length) return <Card><EmptyState title={t("use.lateNoFacilities")} /></Card>;

  const missingCount = entered ? days.filter((d) => !entered.has(d)).length : 0;
  const facility = fid ? locById(fid) : null;

  return (
    <div className="grid gap-4">
      <Card className="gap-0 py-0">
        <div className="grid gap-6 p-6 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
          <div className="grid content-start gap-2">
            <Label htmlFor="late-facility">{t("col.facility")}</Label>
            <Select
              value={fid}
              onValueChange={(v) => {
                setFid(v);
                setDay("");
                setEntered(null);
              }}
            >
              <SelectTrigger id="late-facility" className="w-full"><SelectValue placeholder={t("admin.pickPlace")} /></SelectTrigger>
              <SelectContent>{facilities.map((f) => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>

          <div className="grid content-start gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <Label>{t("use.lateDate")}</Label>
              {fid && entered && (
                <span className="text-xs text-muted-foreground">{t("use.lateMissingCount", { n: missingCount, total: days.length })}</span>
              )}
            </div>
            {!fid ? (
              <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{t("use.lateChooseFacility")}</p>
            ) : closed && !days.length ? (
              <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{t("use.lateNoDays")}</p>
            ) : !entered ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(3.25rem,1fr))] gap-1.5">
                {Array.from({ length: 14 }, (_, i) => <Skeleton key={i} className="h-14 rounded-lg" />)}
              </div>
            ) : (
              <DayGrid days={days} entered={entered} value={day} onChange={setDay} />
            )}
            <p className="text-xs text-muted-foreground">{t("use.lateDateHint")}</p>
          </div>
        </div>

        {facility && day && (
          <div className="flex items-start gap-3 border-t bg-warning-soft/40 px-6 py-3 text-sm">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            <p>
              {day === TODAY
                ? t("use.behalfBanner", { place: facility.name, by: dcc.name })
                : t("use.lateBanner", { place: facility.name, date: date(day), by: dcc.name })}
            </p>
          </div>
        )}
      </Card>

      {facility && day ? (
        <UsageForm
          key={fid + day + version}
          facility={facility}
          lateDate={day === TODAY ? undefined : day}
          onBehalf
          embedded
          onSaved={() => setVersion((v) => v + 1)}
        />
      ) : (
        <Card><EmptyState icon={CalendarClock} title={t("use.lateChoose")} /></Card>
      )}
    </div>
  );
}

function DayGrid({ days, entered, value, onChange }: { days: string[]; entered: Set<string>; value: string; onChange: (d: string) => void }) {
  const { t } = useT();
  return (
    <div role="radiogroup" aria-label={t("use.lateDate")} className="grid grid-cols-[repeat(auto-fill,minmax(3.25rem,1fr))] gap-1.5">
      {days.map((d) => {
        const done = entered.has(d);
        const on = d === value;
        const [dd, mon] = date(d).split(" ");
        const status = done ? t("use.entered") : t("use.missing");
        return (
          <button
            key={d}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={`${date(d)}, ${status}`}
            title={`${date(d)} · ${status}`}
            onClick={() => onChange(d)}
            className={cn(
              "relative flex h-14 flex-col items-center justify-center rounded-lg border text-center transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
              on
                ? "border-primary bg-primary text-primary-foreground"
                : done
                  ? "border-transparent bg-muted/50 text-muted-foreground hover:bg-muted"
                  : "border-warning/40 bg-warning-soft/30 hover:bg-warning-soft/60",
            )}
          >
            <span className="text-base leading-none font-semibold tabular">{dd}</span>
            <span className={cn("mt-1 text-[10px] leading-none uppercase", on ? "text-primary-foreground/80" : "text-muted-foreground")}>{mon}</span>
            {done ? (
              <Check className={cn("absolute top-1 right-1 size-3", on ? "text-primary-foreground" : "text-success")} aria-hidden />
            ) : (
              <span className={cn("absolute top-1.5 right-1.5 size-1.5 rounded-full", on ? "bg-primary-foreground" : "bg-warning")} aria-hidden />
            )}
          </button>
        );
      })}
    </div>
  );
}

// What follows the picked vaccines: each one's diluent and its supply rules (admin). They get their own
// lines, filled in from the vaccine numbers and changeable; they are never picked by hand next to them.
const followIds = (picked: string[]) => [
  ...followTotals(picked.filter((id) => id && itemById(id).type === "ANTIGEN").map((id) => ({ antigenId: id, vials: 1 }))).keys(),
];
// the items a set of rows was entered for by hand, in the catalogue order; an empty line when none
const pickedOf = (rows: Record<string, Row>) => {
  const ids = items.filter((it) => !isTiedDiluent(it) && rows[it.id] && Object.values(rows[it.id]).some((v) => v > 0)).map((it) => it.id);
  const follow = followIds(ids);
  const own = ids.filter((id) => !follow.includes(id));
  return own.length ? own : [""];
};
// keep only the rows of the picked items and what follows them
const prune = (rows: Record<string, Row>, picked: string[]) => {
  const keep = new Set([...picked.filter(Boolean), ...followIds(picked)]);
  return Object.fromEntries(Object.entries(rows).filter(([id]) => keep.has(id)));
};

function UsageForm({
  facility, lateDate, embedded, onBehalf, onSaved,
}: { facility: Location; lateDate?: string; embedded?: boolean; onBehalf?: boolean; onSaved?: () => void }) {
  const { t } = useT();
  const day = lateDate ?? TODAY;
  const late = !!lateDate;
  const draftKey = `epi.usage.${facility.id}.${day}`;
  const lots = lotsOf(facility.id);
  const stockFor = (itemId: string) => lots.filter((l) => l.itemId === itemId).reduce((s, l) => s + l.doses, 0);

  // Rendered only after the session hydrates on the client, so reading the draft here is safe.
  const [rows, setRows] = useState<Record<string, Row>>(() => {
    try {
      return JSON.parse(readStored(draftKey) ?? "{}");
    } catch {
      return {};
    }
  });
  const [picked, setPicked] = useState<string[]>(() => pickedOf(rows));
  const [saved, setSaved] = useState<{ at: number; edits: number; txnId: number; rows: Record<string, Row> } | null>(null);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"form" | "confirm">("form");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const online = useOnline();
  const { reload, version: dataVersion } = useSession();
  // a data reload must not overwrite numbers the user is typing in the open form
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!saved) return;
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [saved]);

  // usage already saved for this day: show it (one entry per day)
  useEffect(() => {
    let alive = true;
    supabaseBrowser()
      .from("stock_transactions")
      .select("id, created_at, edit_count, lines:usage_lines(good, waste_open_vial, waste_vvm, waste_expired, waste_broken, item_id)")
      .eq("type", "USAGE")
      .eq("from_location_id", locDb(facility.id))
      .eq("tran_date", day)
      .neq("status", "CANCELLED")
      .maybeSingle()
      .then(({ data, error }) => {
        if (alive && error) toast.error(errText(t, error));
        if (!alive || !data || openRef.current) return;
        type L = { good: number; waste_open_vial: number; waste_vvm: number; waste_expired: number; waste_broken: number; item_id: number };
        const next: Record<string, Row> = {};
        for (const l of (data.lines ?? []) as unknown as L[]) {
          next[String(l.item_id)] = { good: l.good, openVial: l.waste_open_vial, vvm: l.waste_vvm, expired: l.waste_expired, broken: l.waste_broken };
        }
        // saved follow lines keep the number that was saved
        for (const id of followIds(pickedOf(next))) if (next[id]) next[id].fx = 1;
        setRows(next);
        setPicked(pickedOf(next));
        setSaved({ at: Date.parse(data.created_at as string), edits: data.edit_count as number, txnId: data.id as number, rows: next });
        writeStored(draftKey, null);
      });
    return () => {
      alive = false;
    };
    // dataVersion: usage saved elsewhere (e.g. the DCC on behalf of this facility) shows up after a reload
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facility.id, day, draftKey, dataVersion]);

  const store = (next: Record<string, Row>) => {
    if (!saved) writeStored(draftKey, JSON.stringify(next));
    return next;
  };
  const update = (id: string, k: keyof Row, v: number) => setRows((r) => store({ ...r, [id]: { ...(r[id] ?? blank), [k]: v } }));
  // "used" typed on a follow line: it keeps that number from now on
  const fixGood = (id: string, v: number) => setRows((r) => store({ ...r, [id]: { ...(r[id] ?? blank), good: v, fx: 1 } }));
  const unfix = (id: string) => setRows((r) => store({ ...r, [id]: { ...(r[id] ?? blank), fx: 0 } }));
  // a new set of picked items drops the rows of anything no longer picked or following
  const repick = (next: string[]) => {
    setPicked(next);
    setRows((r) => store(prune(r, next)));
  };
  const pickAt = (i: number, id: string) => repick(picked.map((x, j) => (j === i ? id : x)));
  const removeAt = (i: number) => repick(picked.length > 1 ? picked.filter((_, j) => j !== i) : [""]);

  const calc = useMemo(
    () => {
      // Vaccines and other items are entered by hand. What follows the vaccines (diluent: one pack per
      // vial opened; supplies: the admin rule per dose given or per vial opened) is filled in, and the
      // user can change any of it. Waste on those lines stays by hand.
      const opened = (it: Item, r: Row) => (it.type === "ANTIGEN" ? Math.ceil((r.good + r.openVial) / it.packSize) : 0);
      const main = picked.filter(Boolean).map(itemById);
      const vaccines = main.filter((a) => a.type === "ANTIGEN");
      const suggested = followTotals(vaccines.map((a) => {
        const r = rows[a.id] ?? blank;
        return { antigenId: a.id, vials: opened(a, r), doses: r.good };
      }));
      const shown = followTotals(vaccines.map((a) => ({ antigenId: a.id, vials: 1 })));
      const one = (it: Item, follow?: { from: string[]; base: number }) => {
        const input = rows[it.id] ?? blank;
        const r = follow && !input.fx ? { ...input, good: follow.base } : input;
        const wasted = WASTE.reduce((s, k) => s + (r[k] ?? 0), 0);
        const total = r.good + wasted;
        // a correction replaces the saved usage, so what it took counts as available again
        const back = saved?.rows[it.id] ? saved.rows[it.id].good + WASTE.reduce((s, k) => s + (saved.rows[it.id][k] ?? 0), 0) : 0;
        const stock = stockFor(it.id) + back;
        return {
          it, r, wasted, total, vials: opened(it, r), stock, over: total > stock,
          follow: follow && { from: follow.from.map((x) => itemById(x).name).join(", "), changed: !!input.fx },
        };
      };
      return [
        ...main.map((it) => one(it)),
        ...[...shown.entries()].filter(([id]) => !main.some((m) => m.id === id)).map(([id, f]) => one(itemById(id), { from: f.from, base: suggested.get(id)?.base ?? 0 })),
      ];
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, picked, facility.id, saved],
  );

  const lines = calc.filter((c) => c.total > 0);
  const anyOver = calc.some((c) => c.over);
  const totals = calc.reduce((s, c) => ({ good: s.good + c.r.good, wasted: s.wasted + c.wasted, vials: s.vials + c.vials }), { good: 0, wasted: 0, vials: 0 });
  const minutesLeft = saved ? Math.max(0, 120 - Math.floor((now - saved.at) / 60000)) : 0;
  // a correction is only allowed from the place itself; the server refuses it for an entry made by the DCC
  const canCorrect = !late && !onBehalf && !!saved && saved.edits === 0 && minutesLeft > 0;
  const canSubmit = lines.length > 0 && !anyOver && !busy;
  const hasDraft = !saved && lines.length > 0;

  function close() {
    if (busy) return;
    setOpen(false);
    setStep("form");
    // a correction that was not saved goes back to what is saved
    if (saved) {
      setRows(saved.rows);
      setPicked(pickedOf(saved.rows));
    }
  }

  async function submit() {
    if (!online) {
      // the numbers stay in the draft on this phone; nothing is lost
      toast.warning(t("use.offlineHold"));
      setStep("form");
      return;
    }
    setBusy(true);
    let error: Parameters<typeof errText>[1] = null;
    try {
      const p_lines = lines.map((c) => ({
        item_id: itemDb(c.it.id),
        good: c.r.good,
        waste_open_vial: c.r.openVial,
        waste_vvm: c.r.vvm,
        waste_expired: c.r.expired,
        waste_broken: c.r.broken,
      }));
      const sb = supabaseBrowser();
      ({ error } = saved
        ? await sb.rpc("rpc_usage_edit", { p_txn: saved.txnId, p_lines })
        : await sb.rpc("rpc_usage_save", {
            p_lines,
            p_facility: onBehalf ? locDb(facility.id) : null,
            p_date: lateDate ?? null,
          }));
    } catch (e) {
      setBusy(false);
      setStep("form");
      return toast.error(thrownText(t, e));
    }
    setBusy(false);
    if (error) {
      setStep("form");
      return toast.error(errText(t, error));
    }
    writeStored(draftKey, null);
    setOpen(false);
    setStep("form");
    toast.success(
      saved ? t("use.edited")
        : late ? t("use.lateSaved", { place: facility.name, date: date(day) })
          : onBehalf ? t("use.behalfSaved", { place: facility.name, date: date(day) })
            : t("use.saved"),
    );
    // reload stock everywhere; this screen then reads the saved usage back from the database
    await reload();
    onSaved?.();
  }

  const savedText = late
    ? t("use.lateSavedLocked", { date: date(day) })
    : onBehalf
      ? t("use.behalfSavedLocked", { place: facility.name, date: date(day) })
    : canCorrect
      ? t("use.savedBanner", { m: minutesLeft })
      : t("use.savedFinal");

  const openButton = saved ? (
    canCorrect ? <Button variant="outline" onClick={() => setOpen(true)}><Pencil /> {t("use.editOnce")}</Button> : null
  ) : (
    <Button onClick={() => setOpen(true)}>{hasDraft ? <Pencil /> : <Plus />} {hasDraft ? t("use.continueDraft") : late ? t("use.submitLate") : t("use.enter")}</Button>
  );

  return (
    <div>
      {!embedded && (
        <PageHeader
          title={t("use.title")}
          description={
            <span className="inline-flex flex-wrap items-center gap-2">
              {facility.name} · {date(day)}
              <StatusBadge dot={false}><Lock className="size-3" /> {t("use.todayOnly")}</StatusBadge>
            </span>
          }
          // before saving, the button sits in the empty card; once saved, the correction lives up here
          actions={saved ? openButton : undefined}
        />
      )}

      <div className="mb-4 grid gap-3 empty:hidden">
        {!online && (
          <Alert className="border-warning/30 bg-warning-soft/50">
            <CloudOff className="text-warning" />
            <AlertDescription className="text-foreground">{t("use.offline")}</AlertDescription>
          </Alert>
        )}
        {saved && (
          <Alert className="border-success/30 bg-success-soft/60">
            <CheckCircle2 className="text-success" />
            <AlertTitle>{late ? t("use.lateSavedTitle") : t("use.saved")}</AlertTitle>
            <AlertDescription className="text-foreground">{savedText}</AlertDescription>
          </Alert>
        )}
      </div>

      {saved ? (
        <Card className="gap-0 pb-0">
          <CardHeader className="border-b pb-4">
            <CardTitle>{t("use.savedLines")}</CardTitle>
            <CardDescription>{t("use.formSub", { place: facility.name, date: date(day) })}</CardDescription>
            {embedded && openButton && <CardAction>{openButton}</CardAction>}
          </CardHeader>
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t("col.item")}</TableHead>
                <TableHead>{t("use.good")}</TableHead>
                <TableHead>{t("use.wastedTotal")}</TableHead>
                <TableHead>{t("use.total")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((c) => (
                <TableRow key={c.it.id}>
                  <TableCell className="font-medium">{c.it.name}</TableCell>
                  <TableCell className="tabular">{num(c.r.good)}</TableCell>
                  <TableCell className={cn("tabular", c.wasted > 0 ? "text-warning" : "text-muted-foreground")}>{num(c.wasted)}</TableCell>
                  <TableCell className="font-semibold tabular">{num(c.total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : (
        <Card className="py-0">
          <EmptyState
            icon={hasDraft ? Save : ClipboardList}
            title={t("use.emptyTitle", { date: date(day) })}
            description={hasDraft ? t("use.draftKept") : t("use.emptySub")}
            action={openButton}
          />
        </Card>
      )}

      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-3xl">
          {step === "form" ? (
            <>
              <DialogHeader>
                <DialogTitle>{saved ? t("use.editOnce") : late ? t("use.submitLate") : t("use.title")}</DialogTitle>
                <DialogDescription>{t("use.formSub", { place: facility.name, date: date(day) })}</DialogDescription>
              </DialogHeader>

              <div className="grid gap-3">
                <div className="overflow-hidden rounded-md border">
                  <div className={cn("hidden gap-2 border-b bg-muted/40 px-3 py-2 text-xs font-medium text-muted-foreground md:grid", LINE)}>
                    <span>{t("col.item")}</span>
                    <span className="text-right">{t("use.good")}</span>
                    {WASTE.map((k) => <span key={k} className="truncate text-right">{t(`use.w.${k}`)}</span>)}
                    <span />
                  </div>
                  <ul className="divide-y">
                    {picked.map((id, i) => {
                      const taken = [...picked.filter((x, j) => x && j !== i), ...followIds(picked)];
                      if (!id)
                        return (
                          <li key={i} className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2", LINE)}>
                            <ItemPick value="" taken={taken} onChange={(v) => pickAt(i, v)} />
                            <span className="hidden md:col-span-5 md:block" />
                            <RemoveBtn disabled={picked.length < 2} onClick={() => removeAt(i)} />
                          </li>
                        );
                      return calc
                        .filter((c) => c.it.id === id && !c.follow)
                        .map((c) => (
                          <li key={c.it.id} className={cn("px-3 py-2", c.over && "bg-destructive-soft/40")}>
                            <div className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2", LINE)}>
                              <div className="min-w-0">
                                <ItemPick value={id} taken={taken} onChange={(v) => pickAt(i, v)} />
                                <p className={cn("mt-1 truncate text-xs tabular", c.stock === 0 ? "text-warning" : "text-muted-foreground")}>
                                  {t("use.inStock", { n: num(c.stock) })}{c.vials > 0 ? ` · ${t("use.vialsOpened", { n: c.vials })}` : ""}
                                </p>
                              </div>
                              <RemoveBtn className="md:order-last" onClick={() => removeAt(i)} />
                              <UsageNumbers c={c} onChange={(k, v) => update(c.it.id, k, v)} />
                            </div>
                            {c.over && <p className="mt-1.5 text-xs text-destructive" role="alert">{t("use.overStock", { n: num(c.stock) })}</p>}
                          </li>
                        ));
                    })}
                    {calc.some((c) => c.follow) && (
                      <li className="bg-muted/40 px-3 py-1.5 text-xs font-medium text-muted-foreground">{t("follow.title")}</li>
                    )}
                    {calc.filter((c) => c.follow).map((c) => (
                      <li key={c.it.id} className={cn("bg-muted/20 px-3 py-2", c.over && "bg-destructive-soft/40")}>
                        <div className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2", LINE)}>
                          <div className="min-w-0 pl-3">
                            <p className="truncate text-sm font-medium">{c.it.name}</p>
                            <p className={cn("truncate text-xs", c.stock === 0 ? "text-warning" : "text-muted-foreground")}>
                              {t("follow.with", { items: c.follow!.from })} · {t("use.inStock", { n: num(c.stock) })}
                              {c.follow!.changed && (
                                <button type="button" className="ml-1.5 text-brand hover:underline" onClick={() => unfix(c.it.id)}>
                                  {t("follow.changed")} · ↺
                                </button>
                              )}
                            </p>
                          </div>
                          <span className="md:order-last" />
                          <UsageNumbers c={c} onChange={(k, v) => (k === "good" ? fixGood(c.it.id, v) : update(c.it.id, k, v))} />
                        </div>
                        {c.over && <p className="mt-1.5 text-xs text-destructive" role="alert">{t("use.overStock", { n: num(c.stock) })}</p>}
                      </li>
                    ))}
                  </ul>
                </div>
                <Button
                  variant="outline"
                  className="justify-self-start"
                  disabled={picked.includes("") || picked.length >= items.filter((x) => !isTiedDiluent(x)).length - followIds(picked).length}
                  onClick={() => setPicked((p) => [...p, ""])}
                >
                  <Plus /> {t("action.addLine")}
                </Button>

                <div className="flex flex-wrap items-end gap-x-6 gap-y-2 rounded-md bg-muted/40 px-4 py-3">
                  <div>
                    <p className="text-xs text-muted-foreground">{t("use.total")}</p>
                    <p className="text-xl font-semibold tabular">{num(totals.good + totals.wasted)}</p>
                  </div>
                  <dl className="flex gap-5 text-sm">
                    <Stat label={t("use.good")} value={num(totals.good)} />
                    <Stat label={t("use.wastedTotal")} value={num(totals.wasted)} tone={totals.wasted > 0 ? "warning" : undefined} />
                    <Stat label={t("use.vialsLabel")} value={num(totals.vials)} />
                  </dl>
                  {!saved && (
                    <p className="flex basis-full items-start gap-2 text-xs text-muted-foreground">
                      <Save className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {t("use.draftNote")}
                    </p>
                  )}
                </div>
                {anyOver && <p className="text-xs text-destructive">{t("use.fixOver")}</p>}
              </div>

              <DialogFooter>
                <Button variant="outline" onClick={close}>{t("action.cancel")}</Button>
                <Button disabled={!canSubmit} onClick={() => setStep("confirm")}>{t("use.next")}</Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>{saved ? t("use.confirmEditTitle") : t("use.confirmTitle", { date: date(day) })}</DialogTitle>
                <DialogDescription>
                  {saved ? t("use.confirmEditBody") : late ? t("use.confirmLateBody", { place: facility.name }) : t("use.confirmBody")}
                </DialogDescription>
              </DialogHeader>
              <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border text-sm">
                {lines.map((c) => (
                  <li key={c.it.id} className="flex items-baseline justify-between gap-3 px-3 py-2">
                    <span className="truncate font-medium">{c.it.name}</span>
                    <span className="shrink-0 text-muted-foreground tabular">{t("use.confirmLine", { good: num(c.r.good), waste: num(c.wasted) })}</span>
                  </li>
                ))}
              </ul>
              <DialogFooter>
                <Button variant="outline" disabled={busy} onClick={() => setStep("form")}>{t("use.back")}</Button>
                <Button disabled={busy} onClick={submit}>
                  {busy && <Loader2 className="animate-spin" />}
                  {saved ? t("use.saveEdit") : late ? t("use.submitLate") : t("use.submit")}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

// item | used | 4 x waste | remove; on narrow screens item + remove sit on top, the numbers below
const LINE = "md:grid-cols-[minmax(0,1fr)_repeat(5,4.75rem)_2.25rem]";

/** used + the four waste fields of one line */
function UsageNumbers({ c, onChange }: { c: { it: Item; r: Row }; onChange: (k: keyof Row, v: number) => void }) {
  const { t } = useT();
  return (
    <div className="col-span-2 grid grid-cols-5 gap-2 md:col-span-5">
      <NumField label={t("use.good")} value={c.r.good} strong onChange={(v) => onChange("good", v)} />
      {WASTE.map((k) =>
        // only an antigen vial is opened; diluents and supplies have no opened-vial waste
        k === "openVial" && c.it.type !== "ANTIGEN" ? (
          <NoField key={k} label={t(`use.w.${k}`)} />
        ) : (
          <NumField key={k} label={t(`use.w.${k}`)} value={c.r[k] ?? 0} onChange={(v) => onChange(k, v)} />
        ),
      )}
    </div>
  );
}

function ItemPick({ value, taken, onChange }: { value: string; taken: string[]; onChange: (v: string) => void }) {
  const { t } = useT();
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-full min-w-0" aria-label={t("col.item")}><SelectValue placeholder={t("pick.item")} /></SelectTrigger>
      <SelectContent>
        {items.filter((it) => !isTiedDiluent(it) && !taken.includes(it.id)).map((it) => <SelectItem key={it.id} value={it.id}>{it.name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

function RemoveBtn({ onClick, disabled, className }: { onClick: () => void; disabled?: boolean; className?: string }) {
  const { t } = useT();
  return (
    <Button variant="ghost" size="icon" className={cn("justify-self-end text-muted-foreground hover:text-destructive", className)} disabled={disabled} onClick={onClick} aria-label={t("action.remove")}>
      <Trash2 />
    </Button>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "warning" }) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("font-medium tabular", tone === "warning" && "text-warning")}>{value}</dd>
    </div>
  );
}

/** A field that does not apply to this item, e.g. opened-vial waste for a diluent. */
function NoField({ label }: { label: string }) {
  return (
    <div className="min-w-0" aria-hidden>
      <span className="mb-1 block truncate text-[11px] text-muted-foreground/60 md:hidden">{label}</span>
      <div className="flex h-9 items-center justify-end px-2.5 text-muted-foreground/50">—</div>
    </div>
  );
}

function NumField({
  label, value, onChange, disabled, strong,
}: { label: string; value: number; onChange: (v: number) => void; disabled?: boolean; strong?: boolean }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block truncate text-[11px] text-muted-foreground md:sr-only">{label}</span>
      <Input
        type="number"
        inputMode="numeric"
        min={0}
        disabled={disabled}
        value={value || ""}
        placeholder="0"
        // select on focus so a new number replaces the old one; a wheel scroll must not change a count
        onFocus={(e) => e.currentTarget.select()}
        onWheel={(e) => e.currentTarget.blur()}
        onChange={(e) => onChange(toCount(e.target.value))}
        className={cn("h-9 px-2 text-right tabular", strong ? "border-primary/40 bg-brand-soft/60 font-medium" : "bg-muted/20")}
      />
    </label>
  );
}
