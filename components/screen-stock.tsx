"use client";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { ChevronRight, Loader2, PackageSearch, Search, Trash, Truck } from "lucide-react";
import { toast } from "sonner";
import { supabaseBrowser } from "@/lib/supabase/client";
import { errText } from "@/lib/errors";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import { inTransit, lotsOf, type Lot } from "@/lib/data";
import { childrenOf, daysUntil, descendantsOf, dosesOf, itemById, items, knownItemId, locById, placeKind, type ItemType, type Location } from "@/lib/model";
import { date, num } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { EmptyState, FieldError, PageHeader, Qty, Stat, StatusBadge, VialDoseInput, type Tone } from "./common";
import { VVM, vvmStage } from "./vvm";

export default function StockScreen() {
  const { location } = useSession();
  const { t } = useT();
  const params = useSearchParams();
  const item = params.get("item");
  if (!location) return null;
  const showWhere = location.level !== "FACILITY";

  return (
    <div>
      <PageHeader title={t("stock.title")} description={t("stock.sub", { place: location.name })} />
      {showWhere ? (
        <Tabs defaultValue={item ? "where" : "lots"}>
          <TabsList className="mb-4">
            <TabsTrigger value="lots">{t("stock.tabLots")}</TabsTrigger>
            <TabsTrigger value="where">{t("stock.tabWhere")}</TabsTrigger>
          </TabsList>
          <TabsContent value="lots"><Lots storeId={location.id} /></TabsContent>
          <TabsContent value="where"><WhereIsIt root={location} initialItem={knownItemId(item)} /></TabsContent>
        </Tabs>
      ) : (
        <Lots storeId={location.id} />
      )}
    </div>
  );
}

/** What to do with a lot: FEFO says use the first-expiring good lot of each item first. */
function lotStatus(l: Lot, all: Lot[]): { tone: Tone; key: string } {
  const days = daysUntil(l.expiry);
  if (days <= 0) return { tone: "danger", key: "stock.doNotUse" };
  const first = all.find((x) => x.itemId === l.itemId && daysUntil(x.expiry) > 0);
  if (first?.batchId === l.batchId) return { tone: "info", key: "stock.useFirst" };
  if (vvmStage(days) === 3) return { tone: "warning", key: "stock.expiring" };
  return { tone: "neutral", key: "stock.inDate" };
}

function Lots({ storeId }: { storeId: string }) {
  const { t } = useT();
  const { can, location } = useSession();
  // wastage is recorded at the user's own store only (rpc_wastage)
  const canWaste = can("wastage.create") && location?.id === storeId;
  const [waste, setWaste] = useState<Lot | null>(null);
  const [type, setType] = useState<ItemType | "ALL">("ALL");
  const [q, setQ] = useState("");
  const all = useMemo(() => lotsOf(storeId), [storeId]);
  const lots = useMemo(
    () =>
      all.filter((l) => {
        const it = itemById(l.itemId);
        return (type === "ALL" || it.type === type) && `${it.name} ${l.lot}`.toLowerCase().includes(q.toLowerCase());
      }),
    [all, type, q],
  );

  return (
    <Card className="gap-0 py-0 shadow-none">
      <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center">
        <ToggleGroup type="single" variant="outline" size="sm" value={type} onValueChange={(v) => v && setType(v as ItemType | "ALL")} className="flex-wrap">
          {(["ALL", "ANTIGEN", "DILUENT", "ACCESSORY"] as const).map((ty) => (
            <ToggleGroupItem key={ty} value={ty} className="px-3">{t(`type.${ty}`)}</ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div className="relative sm:ml-auto sm:w-64">
          <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("stock.search")} aria-label={t("stock.search")} className="h-8 pl-8" />
        </div>
      </div>
      {lots.length === 0 ? (
        <EmptyState icon={PackageSearch} title={t("stock.emptyTitle")} description={t("stock.emptySub")} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-3 sm:pl-4">{t("col.item")}</TableHead>
              <TableHead className="hidden sm:table-cell">{t("col.lot")}</TableHead>
              <TableHead>{t("col.expiry")}</TableHead>
              <TableHead className="text-right">{t("col.onHand")}</TableHead>
              <TableHead className={cn("hidden text-right sm:table-cell", !canWaste && "pr-4")}>{t("col.status")}</TableHead>
              {canWaste && <TableHead className="w-0 pr-4"><span className="sr-only">{t("col.actions")}</span></TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {lots.map((l) => {
              const stage = vvmStage(daysUntil(l.expiry));
              const st = lotStatus(l, all);
              return (
                <TableRow key={l.batchId} className={cn(stage === 4 && "bg-destructive-soft/50 hover:bg-destructive-soft/70")}>
                  <TableCell className="pl-3 font-medium sm:pl-4">
                    {itemById(l.itemId).name}
                    <span className="block font-mono text-xs font-normal text-muted-foreground sm:hidden">{l.lot}</span>
                    <StatusBadge tone={st.tone} className="mt-1 px-1.5 sm:hidden">{t(st.key)}</StatusBadge>
                  </TableCell>
                  <TableCell className="hidden font-mono text-xs text-muted-foreground sm:table-cell">{l.lot}</TableCell>
                  <TableCell><VVM expiry={l.expiry} /></TableCell>
                  <TableCell className="text-right"><Qty itemId={l.itemId} doses={l.doses} /></TableCell>
                  <TableCell className={cn("hidden text-right sm:table-cell", !canWaste && "pr-4")}>
                    <StatusBadge tone={st.tone}>{t(st.key)}</StatusBadge>
                  </TableCell>
                  {canWaste && (
                    <TableCell className="pr-4">
                      <Button variant="ghost" size="icon-sm" aria-label={t("waste.open")} title={t("waste.open")} onClick={() => setWaste(l)} className="text-muted-foreground hover:text-destructive">
                        <Trash />
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {waste && <WastageDialog key={waste.batchId} lot={waste} onClose={() => setWaste(null)} />}
    </Card>
  );
}

type Reason = "VVM" | "EXPIRED" | "BROKEN";

/** Closed vials of one lot that can no longer be used. The database checks the same rules (rpc_wastage). */
function WastageDialog({ lot, onClose }: { lot: Lot; onClose: () => void }) {
  const { t } = useT();
  const { reload } = useSession();
  const it = itemById(lot.itemId);
  const expired = daysUntil(lot.expiry) <= 0;
  const maxVials = Math.floor(lot.doses / it.packSize);
  const [vials, setVials] = useState(0);
  // an expired lot is only wasted as Expired; a lot in date never is
  const [reason, setReason] = useState<Reason | "">(expired ? "EXPIRED" : "");
  const [busy, setBusy] = useState(false);
  const qtyError = vials > maxVials ? t("waste.over") : null;
  const valid = vials > 0 && !qtyError && !!reason;

  async function submit() {
    if (!valid) return;
    setBusy(true);
    const { error } = await supabaseBrowser().rpc("rpc_wastage", { p_batch: Number(lot.batchId), p_quantity: vials * it.packSize, p_reason: reason });
    setBusy(false);
    if (error) return toast.error(errText(t, error));
    toast.success(t("waste.done", { n: num(vials * it.packSize), item: it.name, reason: t(`reason.${reason}`) }));
    onClose();
    await reload();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("waste.title")}</DialogTitle>
          <DialogDescription>
            {it.name} · <span className="font-mono">{lot.lot}</span> · {date(lot.expiry)} · {t("waste.available", { n: num(lot.doses) })}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label>{t("waste.vials")}</Label>
            <VialDoseInput itemId={it.id} value={vials} max={maxVials} onChange={setVials} label={t("waste.vials")} />
            <FieldError>{qtyError}</FieldError>
            {!qtyError && <p className="text-xs text-muted-foreground">{t("waste.dosesHint", { pack: it.packSize })}</p>}
          </div>
          <div className="grid gap-2">
            <Label htmlFor="waste-reason">{t("waste.reason")}</Label>
            <Select value={reason} onValueChange={(v) => setReason(v as Reason)} disabled={expired}>
              <SelectTrigger id="waste-reason" className="w-full"><SelectValue placeholder={t("val.reasonPick")} /></SelectTrigger>
              <SelectContent>
                {(["VVM", "BROKEN", "EXPIRED"] as const).map((r) => (
                  <SelectItem key={r} value={r} disabled={r === "EXPIRED" ? !expired : expired}>{t(`reason.${r}`)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{expired ? t("waste.expiredOnly") : t("waste.reasonHint")}</p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>{t("action.cancel")}</Button>
          <Button variant="destructive" disabled={!valid || busy} onClick={submit}>
            {busy && <Loader2 className="animate-spin" />}
            {t("waste.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function WhereIsIt({ root, initialItem }: { root: Location; initialItem: string }) {
  const { t } = useT();
  const [picked, setItemId] = useState(initialItem);
  const itemId = knownItemId(picked);
  const [open, setOpen] = useState<Record<string, boolean>>({ [root.id]: true });
  const it = itemById(itemId);
  const allIds = [root.id, ...descendantsOf(root.id).map((l) => l.id)];
  const transit = inTransit(allIds).flatMap((tr) => tr.lines.filter((l) => l.itemId === itemId).map((l) => ({ tr, l })));
  const transitDoses = transit.reduce((s, x) => s + x.l.vials * it.packSize, 0);
  const inStores = dosesOf(allIds, itemId);
  const subtree = (id: string) => [id, ...descendantsOf(id).map((l) => l.id)];

  const rows: { loc: Location; depth: number }[] = [];
  const walk = (loc: Location, depth: number) => {
    rows.push({ loc, depth });
    if (open[loc.id]) childrenOf(loc.id).forEach((c) => walk(c, depth + 1));
  };
  walk(root, 0);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
      <Card className="gap-0 py-0 shadow-none">
        <div className="flex flex-wrap items-center gap-3 border-b p-4">
          <Select value={itemId} onValueChange={setItemId}>
            <SelectTrigger className="w-52" aria-label={t("col.item")}><SelectValue /></SelectTrigger>
            <SelectContent>
              {items.map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <p className="text-sm text-muted-foreground">{t("where.hint")}</p>
        </div>
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-4">{t("col.place")}</TableHead>
              <TableHead className="hidden text-right sm:table-cell">{t("col.ownStore")}</TableHead>
              <TableHead className="pr-4 text-right">{t("col.totalBelow")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(({ loc, depth }) => {
              const kids = childrenOf(loc.id);
              const total = dosesOf(subtree(loc.id), itemId);
              return (
                <TableRow key={loc.id} className={cn(!loc.active && "opacity-50")}>
                  <TableCell className="pl-4">
                    <div className="flex items-center gap-1.5" style={{ paddingLeft: depth * 20 }}>
                      {kids.length ? (
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => setOpen((o) => ({ ...o, [loc.id]: !o[loc.id] }))}
                          aria-expanded={!!open[loc.id]}
                          aria-label={loc.name}
                        >
                          <ChevronRight className={cn("transition-transform duration-150", open[loc.id] && "rotate-90")} />
                        </Button>
                      ) : (
                        <span className="w-6" />
                      )}
                      <span className={cn(depth === 0 && "font-semibold", depth === 1 && "font-medium")}>{loc.name}</span>
                      {loc.ownership && <StatusBadge dot={false}>{placeKind(t, loc)}</StatusBadge>}
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-right text-muted-foreground sm:table-cell tabular">{num(dosesOf([loc.id], itemId))}</TableCell>
                  <TableCell className="pr-4 text-right">
                    {total === 0 ? <StatusBadge tone="danger">{t("stock.out")}</StatusBadge> : <Qty itemId={itemId} doses={total} />}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Card>

      <div className="grid content-start gap-4">
        <Card className="shadow-none">
          <CardHeader>
            <CardDescription>{t("where.total", { item: it.name })}</CardDescription>
            <CardTitle className="text-3xl font-semibold tracking-tight tabular">{num(inStores + transitDoses)}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="divide-y">
              <Stat label={t("where.inStores")} value={num(inStores)} />
              <Stat label={t("where.inTransit")} value={num(transitDoses)} />
            </dl>
            <p className="mt-3 text-xs text-muted-foreground">{t("where.ledgerNote")}</p>
          </CardContent>
        </Card>
        <Card className="gap-0 pb-0 shadow-none">
          <CardHeader className="border-b pb-4">
            <CardTitle className="text-base">{t("where.inTransit")}</CardTitle>
          </CardHeader>
          {transit.length === 0 ? (
            <EmptyState icon={Truck} title={t("dash.noTransit")} className="py-8" />
          ) : (
            <ul className="divide-y">
              {transit.map(({ tr, l }, i) => (
                <li key={i} className="flex items-center gap-3 px-6 py-3 text-sm">
                  <Truck className="size-4 shrink-0 text-primary" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{locById(tr.toId).name}</span>
                    <span className="text-xs text-muted-foreground">{tr.ref}</span>
                  </span>
                  <span className="tabular">{num(l.vials * it.packSize)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
