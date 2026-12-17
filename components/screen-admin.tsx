"use client";
// Administration: for the ADMIN role and the region store, and the database enforces it again
// (app.require_admin in every rpc_*, admin check in /api/admin/users).
import { useEffect, useState } from "react";
import {
  AlertTriangle, Check, CheckCircle2, ChevronRight, Download, Eye, EyeOff, KeyRound, Loader2, Lock, LockOpen, Pencil, Plus, Search,
  ShieldAlert, Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import { supabaseBrowser } from "@/lib/supabase/client";
import { itemDb, locDb } from "@/lib/live";
import { errText, thrownText } from "@/lib/errors";
import {
  regionId, TODAY, audit, batches, childrenOf, itemById, items, locById,
  locations, periods, placeKind, roleLabel, rules, transfers, users, type Item, type ItemType, type Location, type SupplyRule, type User,
} from "@/lib/model";
import { date, dateTime, monthLabel } from "@/lib/format";
import { cn, csvCell } from "@/lib/utils";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { EmptyState, FieldError, PageHeader, StatusBadge } from "./common";
import { ActionsHead, FilterMenu, Paged, RowAction, RowActions, optionsOf, useFilters, type FilterGroup } from "./data-table";

type T = ReturnType<typeof useT>["t"];

function useAdmin() {
  const role = useSession().user?.role;
  return role === "ADMIN" || role === "REGION";
}
function NoAccess() {
  const { t } = useT();
  return <Card><EmptyState icon={ShieldAlert} title={t("admin.noAccess")} description={t("admin.noAccessSub")} /></Card>;
}

/** run an rpc, toast the result, reload data; returns true on success */
function useRpc() {
  const { t } = useT();
  const { reload } = useSession();
  const [busy, setBusy] = useState(false);
  async function run(name: string, args: Record<string, unknown> | (() => Record<string, unknown>), ok: string) {
    setBusy(true);
    let error: Parameters<typeof errText>[1];
    try {
      ({ error } = await supabaseBrowser().rpc(name, typeof args === "function" ? args() : args));
    } catch (e) {
      setBusy(false);
      toast.error(thrownText(t, e));
      return false;
    }
    setBusy(false);
    if (error) {
      toast.error(errText(t, error));
      return false;
    }
    toast.success(ok);
    await reload();
    return true;
  }
  return { busy, run };
}

/** calls /api/admin/users (auth admin API, server side) */
async function usersApi(method: "POST" | "PATCH" | "DELETE", body: Record<string, unknown>) {
  let res: Response;
  try {
    res = await fetch("/api/admin/users", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    return { message: "NETWORK" };
  }
  if (res.ok) return null;
  const j = await res.json().catch(() => ({}));
  return { message: (j.code as string) ?? "UNKNOWN" };
}


function ConfirmDelete({ open, title, body, onCancel, onConfirm, busy }: { open: boolean; title: string; body: string; onCancel: () => void; onConfirm: () => void; busy: boolean }) {
  const { t } = useT();
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>{t("action.cancel")}</Button>
          <Button variant="destructive" disabled={busy} onClick={onConfirm}>
            {busy && <Loader2 className="animate-spin" />}
            {t("action.delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ================= Locations ================= */
type Kind = "DCC" | "HF" | "GOV" | "PRIVATE";

export function LocationsScreen() {
  const { t } = useT();
  const admin = useAdmin();
  const [open, setOpen] = useState<Record<string, boolean>>({ [regionId()]: true });
  const [edit, setEdit] = useState<{ loc?: Location; parent: Location } | null>(null);
  const [del, setDel] = useState<Location | null>(null);
  const [q, setQ] = useState("");
  const { filters, setFilters, pass } = useFilters();
  const { busy, run } = useRpc();
  if (!admin) return <NoAccess />;

  const root = locations.find((l) => l.level === "REGION");
  if (!root) return null;
  const counts = {
    dcc: locations.filter((l) => l.level === "DCC").length,
    hf: locations.filter((l) => l.facilityType === "HF").length,
    hosp: locations.filter((l) => l.facilityType === "HOSPITAL").length,
  };
  const rows: { loc: Location; depth: number }[] = [];
  const walk = (loc: Location, depth: number) => {
    rows.push({ loc, depth });
    if (open[loc.id]) childrenOf(loc.id).forEach((c) => walk(c, depth + 1));
  };
  walk(root, 0);
  const kindOf = (l: Location) => placeKind(t, l);
  const activeOf = (l: Location) => (l.active ? "active" : "inactive");
  const filtering = Object.values(filters).some((v) => v.length > 0);
  const needle = q.trim().toLowerCase();
  // a search or a filter shows a flat list of every match; otherwise the tree
  const flat = needle || filtering;
  const shown = flat
    ? locations.filter((l) => l.name.toLowerCase().includes(needle) && pass("kind", kindOf(l)) && pass("status", activeOf(l))).map((loc) => ({ loc, depth: 0 }))
    : rows;
  const groups: FilterGroup[] = [
    { id: "kind", label: t("filter.type"), options: optionsOf(locations, kindOf, (v) => v) },
    { id: "status", label: t("filter.status"), options: optionsOf(locations, activeOf, (v) => t(`admin.${v}`), ["active", "inactive"]) },
  ];

  return (
    <div>
      <PageHeader
        title={t("nav.locations")}
        description={t("admin.locSub", { dcc: counts.dcc, hf: counts.hf, hosp: counts.hosp })}
        actions={<Button onClick={() => setEdit({ parent: root })}><Plus /> {t("admin.addPlace")}</Button>}
      />
      <Card className="gap-0 py-0">
        <div className="flex items-center gap-2 border-b p-3 sm:px-4">
          <div className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("admin.searchPlaces")} aria-label={t("admin.searchPlaces")} className="pl-8" />
          </div>
          <FilterMenu groups={groups} value={filters} onChange={setFilters} />
        </div>
        {shown.length === 0 ? (
          <EmptyState title={t("table.noMatch")} className="py-10" />
        ) : (
        <Paged rows={shown} resetKey={flat ? `${needle}|${JSON.stringify(filters)}` : ""}>{(page) => (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>{t("col.place")}</TableHead>
              <TableHead className="hidden sm:table-cell">{t("col.type")}</TableHead>
              <TableHead className="hidden md:table-cell">{t("col.status")}</TableHead>
              <ActionsHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {page.map(({ loc, depth }) => {
              const kids = flat ? [] : childrenOf(loc.id);
              return (
                <TableRow key={loc.id} className={cn(!loc.active && "text-muted-foreground")}>
                  <TableCell>
                    <div className="flex items-center gap-1.5" style={{ paddingLeft: depth * 20 }}>
                      {kids.length ? (
                        <Button variant="ghost" size="icon-xs" onClick={() => setOpen((o) => ({ ...o, [loc.id]: !o[loc.id] }))} aria-expanded={!!open[loc.id]} aria-label={loc.name}>
                          <ChevronRight className={cn("transition-transform duration-150", open[loc.id] && "rotate-90")} />
                        </Button>
                      ) : (
                        <span className="w-6" />
                      )}
                      <span className={cn(depth < 2 && "font-medium")}>{loc.name}</span>
                      {needle && loc.parentId && <span className="truncate text-xs text-muted-foreground">{locById(loc.parentId).name}</span>}
                      {kids.length > 0 && <span className="text-xs text-muted-foreground tabular">{kids.length}</span>}
                    </div>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <Badge variant="outline" className="font-normal">{placeKind(t, loc)}</Badge>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    {loc.active ? <StatusBadge tone="success">{t("admin.active")}</StatusBadge> : <StatusBadge>{t("admin.inactive")}</StatusBadge>}
                  </TableCell>
                  <TableCell>
                    <RowActions>
                      <RowAction label={t("action.edit")} onClick={() => setEdit({ loc, parent: loc.parentId ? locById(loc.parentId) : loc })}><Pencil /></RowAction>
                      {loc.level !== "REGION" && (
                        <RowAction label={t("action.delete")} danger onClick={() => setDel(loc)}><Trash2 /></RowAction>
                      )}
                    </RowActions>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        )}</Paged>
        )}
      </Card>
      <p className="mt-3 px-4 text-xs text-muted-foreground">{t("admin.locRules")}</p>

      {edit && <LocationDialog key={(edit.loc?.id ?? "new") + edit.parent.id} loc={edit.loc} parent={edit.parent} onClose={() => setEdit(null)} />}
      <ConfirmDelete
        open={!!del}
        busy={busy}
        title={t("admin.deleteTitle", { name: del?.name ?? "" })}
        body={t("admin.deletePlaceBody")}
        onCancel={() => setDel(null)}
        onConfirm={async () => {
          if (del && (await run("rpc_location_delete", { p_id: locDb(del.id) }, t("admin.deleted", { name: del.name })))) setDel(null);
        }}
      />
    </div>
  );
}

function LocationDialog({ loc, parent, onClose }: { loc?: Location; parent: Location; onClose: () => void }) {
  const { t } = useT();
  const { busy, run } = useRpc();
  const isRegion = loc?.level === "REGION";
  const root = locations.find((l) => l.level === "REGION")!;
  const [name, setName] = useState(loc?.name ?? "");
  // a new place starts with nothing chosen: the admin picks level, type and ownership
  const [level, setLevel] = useState<"DCC" | "FACILITY" | "">(loc?.level === "FACILITY" ? "FACILITY" : loc ? "DCC" : "");
  const [ft, setFt] = useState<"HF" | "HOSPITAL" | "">(loc?.facilityType ?? "");
  const [own, setOwn] = useState<"GOVERNMENT" | "PRIVATE" | "">(loc?.ownership ?? "");
  const [parentId, setParentId] = useState(loc?.parentId ?? (parent.level === "DCC" ? parent.id : ""));
  const [active, setActive] = useState(loc?.active ?? true);

  // database rules: DCC and government hospital sit under the region, the rest under a DCC
  const kindFor = (lv: string, f: string, o: string): Kind | null =>
    lv === "DCC" ? "DCC" : lv !== "FACILITY" || !f ? null : f === "HF" ? "HF" : o === "GOVERNMENT" ? "GOV" : o === "PRIVATE" ? "PRIVATE" : null;
  const kind = kindFor(level, ft, own);
  const needsType = level === "FACILITY";
  const needsOwn = needsType && ft === "HOSPITAL";
  const underRegion = kind === "DCC" || kind === "GOV";
  const parents = underRegion ? [root] : locations.filter((l) => l.level === "DCC" && (l.active || l.id === parentId));
  const parentOk = !!kind && parents.some((p) => p.id === parentId);
  const nameErr = name.length > 0 && name.trim().length < 3 ? t("val.nameMin", { n: 3 }) : null;
  const pickParent = (k: Kind | null) => {
    if (k === "DCC" || k === "GOV") setParentId(root.id);
    else if (!locations.some((l) => l.level === "DCC" && l.id === parentId)) setParentId("");
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{loc ? t("admin.editPlace") : t("admin.addTitle")}</DialogTitle>
          <DialogDescription>{loc ? loc.name : t("admin.addSub", { place: parent.name })}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-2 sm:col-span-2">
            <Label htmlFor="loc-name">{t("admin.name")}</Label>
            <Input id="loc-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} aria-invalid={!!nameErr || undefined} />
            <FieldError>{nameErr}</FieldError>
          </div>
          {!isRegion && (
            <>
              <div className="grid gap-2">
                <Label htmlFor="loc-level">{t("admin.level")}</Label>
                <Select value={level} onValueChange={(v) => { setLevel(v as "DCC" | "FACILITY"); pickParent(kindFor(v, ft, own)); }}>
                  <SelectTrigger id="loc-level" className="w-full"><SelectValue placeholder={t("admin.pick")} /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="DCC">{t("level.DCC")}</SelectItem>
                    <SelectItem value="FACILITY">{t("level.FACILITY")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="loc-type">{t("admin.facilityType")}</Label>
                <Select value={needsType ? ft : ""} onValueChange={(v) => { setFt(v as "HF" | "HOSPITAL"); pickParent(kindFor(level, v, own)); }} disabled={!needsType}>
                  <SelectTrigger id="loc-type" className="w-full"><SelectValue placeholder={needsType ? t("admin.pick") : "—"} /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="HF">{t("level.HF")}</SelectItem>
                    <SelectItem value="HOSPITAL">{t("level.HOSPITAL")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="loc-own">{t("admin.ownership")}</Label>
                <Select value={needsOwn ? own : ""} onValueChange={(v) => { setOwn(v as "GOVERNMENT" | "PRIVATE"); pickParent(kindFor(level, ft, v)); }} disabled={!needsOwn}>
                  <SelectTrigger id="loc-own" className="w-full"><SelectValue placeholder={needsOwn ? t("admin.pick") : "—"} /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="GOVERNMENT">{t("loc.gov")}</SelectItem>
                    <SelectItem value="PRIVATE">{t("loc.private")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="loc-parent">{t("admin.parent")}</Label>
                <Select value={parentOk ? parentId : ""} onValueChange={setParentId} disabled={!kind || underRegion}>
                  <SelectTrigger id="loc-parent" className="w-full min-w-0"><SelectValue placeholder={kind && !underRegion ? t("admin.pickPlace") : "—"} /></SelectTrigger>
                  <SelectContent>{parents.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}</SelectContent>
                </Select>
                {!!kind && !underRegion && !parentOk && <FieldError>{t("err.PARENT_REQUIRED")}</FieldError>}
              </div>
              <div className="grid gap-2 sm:col-span-2">
                <Label htmlFor="loc-status">{t("col.status")}</Label>
                <Select value={active ? "1" : "0"} onValueChange={(v) => setActive(v === "1")}>
                  <SelectTrigger id="loc-status" className="w-full sm:w-[calc(50%-0.5rem)]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">{t("admin.active")}</SelectItem>
                    <SelectItem value="0">{t("admin.inactive")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </>
          )}
          {!loc && <p className="text-xs text-muted-foreground sm:col-span-2">{t("admin.storeAuto")}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("action.cancel")}</Button>
          <Button
            disabled={busy || name.trim().length < 3 || (!isRegion && !parentOk)}
            onClick={async () => {
              const ok = await run(
                "rpc_location_save",
                () => ({ p_id: loc ? locDb(loc.id) : null, p_name: name.trim(), p_parent_id: isRegion ? null : locDb(parentId), p_kind: isRegion ? "DCC" : kind, p_is_active: active }),
                t("admin.savedName", { name }),
              );
              if (ok) onClose();
            }}
          >
            {busy && <Loader2 className="animate-spin" />}
            {t("action.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ================= Items ================= */
export function ItemsScreen() {
  const { t } = useT();
  const admin = useAdmin();
  const [edit, setEdit] = useState<Item | "new" | null>(null);
  const [del, setDel] = useState<Item | null>(null);
  const { busy, run } = useRpc();
  const [q, setQ] = useState("");
  const { filters, setFilters, pass } = useFilters();
  if (!admin) return <NoAccess />;
  const parentOf = (it: Item) => (it.parentId ? "child" : "top");
  const list = items.filter((it) => it.name.toLowerCase().includes(q.trim().toLowerCase()) && pass("type", it.type) && pass("parent", parentOf(it)));
  const groups: FilterGroup[] = [
    { id: "type", label: t("filter.type"), options: optionsOf(items, (it) => it.type, (v) => t(`type.${v}`), ["ANTIGEN", "DILUENT", "ACCESSORY"]) },
    { id: "parent", label: t("admin.parent"), options: optionsOf(items, parentOf, (v) => t(v === "child" ? "filter.hasParent" : "filter.noParent"), ["top", "child"]) },
  ];
  return (
    <div>
      <PageHeader title={t("nav.items")} description={t("admin.itemsSub")} actions={<Button onClick={() => setEdit("new")}><Plus /> {t("admin.newItem")}</Button>} />
      <Card className="gap-0 py-0">
        <div className="flex items-center gap-2 border-b p-3 sm:px-4">
          <div className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("admin.searchItems")} aria-label={t("admin.searchItems")} className="pl-8" />
          </div>
          <FilterMenu groups={groups} value={filters} onChange={setFilters} />
        </div>
        {list.length === 0 ? (
          <EmptyState title={t("table.noMatch")} className="py-10" />
        ) : (
        <Paged rows={list}>{(page) => (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>{t("col.item")}</TableHead>
              <TableHead>{t("col.type")}</TableHead>
              <TableHead className="hidden md:table-cell">{t("admin.parent")}</TableHead>
              <TableHead>{t("admin.packSize")}</TableHead>
              <ActionsHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {page.map((it) => {
              return (
                <TableRow key={it.id}>
                  <TableCell>
                    <span className="font-medium">{it.name}</span>
                  </TableCell>
                  <TableCell><StatusBadge tone={it.type === "ANTIGEN" ? "info" : "neutral"} dot={false}>{t(`type.${it.type}`)}</StatusBadge></TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell">{it.parentId ? itemById(it.parentId).name : "—"}</TableCell>
                  <TableCell className="tabular">{it.packSize}</TableCell>
                  <TableCell>
                    <RowActions>
                      <RowAction label={t("action.edit")} onClick={() => setEdit(it)}><Pencil /></RowAction>
                      <RowAction label={t("action.delete")} danger onClick={() => setDel(it)}><Trash2 /></RowAction>
                    </RowActions>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        )}</Paged>
        )}
      </Card>

      {edit && <ItemDialog key={edit === "new" ? "new" : edit.id} item={edit === "new" ? undefined : edit} onClose={() => setEdit(null)} />}
      <ConfirmDelete
        open={!!del}
        busy={busy}
        title={t("admin.deleteTitle", { name: del?.name ?? "" })}
        body={t("admin.deleteItemBody")}
        onCancel={() => setDel(null)}
        onConfirm={async () => {
          if (del && (await run("rpc_item_delete", { p_id: itemDb(del.id) }, t("admin.deleted", { name: del.name })))) setDel(null);
        }}
      />
    </div>
  );
}

function ItemDialog({ item, onClose }: { item?: Item; onClose: () => void }) {
  const { t } = useT();
  const { busy, run } = useRpc();
  const [name, setName] = useState(item?.name ?? "");
  // a new item starts with nothing chosen, so the admin picks each value on purpose
  const [type, setType] = useState<ItemType | "">(item?.type ?? "");
  const [parent, setParent] = useState(item?.parentId ?? "");
  // the "choose an antigen" error waits until the admin has opened the list and left it empty
  const [parentTouched, setParentTouched] = useState(false);
  const parentErr = parentTouched && !parent;
  const [baseUnit, setBaseUnit] = useState(item?.baseUnit ?? "");
  const [packUnit, setPackUnit] = useState(item?.packUnit ?? "");
  const [packSize, setPackSize] = useState(item ? String(item.packSize) : "");
  const lots = item ? batches.filter((b) => b.itemId === item.id) : [];
  // supplies that go with an antigen (its diluent is linked from the diluent's own dialog)
  const [supplies, setSupplies] = useState<{ itemId: string; qty: string; per: SupplyRule["per"] }[]>(() =>
    item ? rules.filter((r) => r.antigenId === item.id).map((r) => ({ itemId: r.itemId, qty: String(r.qty), per: r.per })) : [],
  );
  const supplyItems = items.filter((i) => i.type === "ACCESSORY");
  const diluents = item ? items.filter((i) => i.type === "DILUENT" && i.parentId === item.id) : [];
  const setSupply = (i: number, patch: Partial<(typeof supplies)[number]>) => setSupplies((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const supplyBad = supplies.some((s) => !s.itemId || !(Number(s.qty) > 0) || Number(s.qty) > 999999);
  const nameErr = name.length > 0 && name.trim().length < 2 ? t("val.nameMin", { n: 2 }) : null;
  const packErr = packSize !== "" && (Number(packSize) < 1 || Number(packSize) > 10000) ? t("val.packSize") : null;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{item ? item.name : t("admin.newItem")}</DialogTitle>
          <DialogDescription>{t("admin.itemDialogSub")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="it-name">{t("admin.name")}</Label>
            <Input id="it-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} aria-invalid={!!nameErr || undefined} />
            <FieldError>{nameErr}</FieldError>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="it-type">{t("col.type")}</Label>
            <Select value={type} onValueChange={(v) => setType(v as ItemType)}>
              <SelectTrigger id="it-type" className="w-full"><SelectValue placeholder={t("admin.pick")} /></SelectTrigger>
              <SelectContent>
                {(["ANTIGEN", "DILUENT", "ACCESSORY"] as const).map((x) => <SelectItem key={x} value={x}>{t(`type.${x}`)}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {type === "DILUENT" && (
            <div className="grid gap-2 sm:col-span-2">
              <Label htmlFor="it-parent">{t("admin.parent")}</Label>
              <Select value={parent} onValueChange={setParent} onOpenChange={(o) => !o && setParentTouched(true)}>
                <SelectTrigger id="it-parent" className="w-full" aria-invalid={parentErr || undefined}><SelectValue placeholder={t("admin.pickAntigen")} /></SelectTrigger>
                <SelectContent>{items.filter((i) => i.type === "ANTIGEN" && i.id !== item?.id).map((i) => <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>)}</SelectContent>
              </Select>
              {parentErr ? (
                <FieldError>{t("err.DILUENT_NEEDS_ANTIGEN")}</FieldError>
              ) : (
                !parent && <p className="text-xs text-muted-foreground">{t("err.DILUENT_NEEDS_ANTIGEN")}</p>
              )}
            </div>
          )}
          <div className="grid gap-2">
            <Label htmlFor="it-base">{t("admin.baseUnit")}</Label>
            <Select value={baseUnit} onValueChange={setBaseUnit}>
              <SelectTrigger id="it-base" className="w-full"><SelectValue placeholder={t("admin.pick")} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="dose">{t("unit.doses")}</SelectItem>
                <SelectItem value="pcs">{t("unit.pcs")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="it-packunit">{t("admin.packUnit")}</Label>
            <Select value={packUnit} onValueChange={setPackUnit}>
              <SelectTrigger id="it-packunit" className="w-full"><SelectValue placeholder={t("admin.pick")} /></SelectTrigger>
              <SelectContent>
                <SelectItem value="vial">{t("unit1.vial")}</SelectItem>
                <SelectItem value="box">{t("unit1.box")}</SelectItem>
                <SelectItem value="pcs">{t("unit1.pcs")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2 sm:col-span-2">
            <Label htmlFor="it-pack">{t("admin.unit")}</Label>
            {/* digits only: anything else typed or pasted is dropped */}
            <Input
              id="it-pack"
              inputMode="numeric"
              pattern="[0-9]*"
              value={packSize}
              onChange={(e) => setPackSize(e.target.value.replace(/\D/g, "").slice(0, 5))}
              aria-invalid={!!packErr || undefined}
              className="tabular sm:w-1/2"
            />
            {packErr ? <FieldError>{packErr}</FieldError> : <p className="text-xs text-muted-foreground">{t("admin.packLocked")}</p>}
          </div>
        </div>

        {type === "ANTIGEN" && (
          <>
            <Separator />
            <div className="grid gap-2">
              <div>
                <p className="text-sm font-medium">{t("admin.supplies")}</p>
                <p className="text-xs text-muted-foreground">{t("admin.suppliesSub")}</p>
              </div>
              {diluents.map((d) => (
                <p key={d.id} className="rounded-md bg-muted/40 px-3 py-2 text-sm">{t("admin.diluentLinked", { name: d.name })}</p>
              ))}
              {supplies.length === 0 && diluents.length === 0 && <p className="text-sm text-muted-foreground">{t("admin.noSupplies")}</p>}
              {supplies.map((s, i) => (
                <div key={i} className="grid grid-cols-[minmax(0,1fr)_5rem_7.5rem_auto] items-center gap-2">
                  <Select value={s.itemId} onValueChange={(v) => setSupply(i, { itemId: v })}>
                    <SelectTrigger className="w-full min-w-0" aria-label={t("admin.pickSupply")}><SelectValue placeholder={t("admin.pickSupply")} /></SelectTrigger>
                    <SelectContent>
                      {supplyItems
                        .filter((x) => x.id === s.itemId || !supplies.some((o) => o.itemId === x.id))
                        .map((x) => <SelectItem key={x.id} value={x.id}>{x.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Input
                    aria-label={t("admin.qty")}
                    inputMode="decimal"
                    value={s.qty}
                    onChange={(e) => setSupply(i, { qty: e.target.value.replace(/[^0-9.]/g, "") })}
                    className="tabular"
                  />
                  <Select value={s.per} onValueChange={(v) => setSupply(i, { per: v as SupplyRule["per"] })}>
                    <SelectTrigger className="w-full" aria-label={t("admin.qty")}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="DOSE">{t("admin.perDose")}</SelectItem>
                      <SelectItem value="VIAL">{t("admin.perVial")}</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button variant="ghost" size="icon-sm" aria-label={t("action.delete")} onClick={() => setSupplies((x) => x.filter((_, j) => j !== i))}>
                    <Trash2 />
                  </Button>
                </div>
              ))}
              <Button
                variant="outline"
                size="sm"
                className="justify-self-start"
                disabled={supplies.length >= supplyItems.length}
                onClick={() => setSupplies((x) => [...x, { itemId: "", qty: "1", per: "DOSE" }])}
              >
                <Plus /> {t("admin.addSupply")}
              </Button>
              {supplyBad && <FieldError>{t("val.supplyQty")}</FieldError>}
            </div>
          </>
        )}

        {item && (
          <>
            <Separator />
            <div>
              <p className="text-sm font-medium">{t("admin.lots")}</p>
              <p className="mb-2 text-xs text-muted-foreground">{t("admin.lotsSub")}</p>
              {lots.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("admin.noLots")}</p>
              ) : (
                <ul className="divide-y rounded-lg border">
                  {lots.map((b) => <LotRow key={b.id} id={b.id} lot={b.lot} expiry={b.expiry} />)}
                </ul>
              )}
            </div>
          </>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("action.cancel")}</Button>
          <Button
            disabled={busy || name.trim().length < 2 || !type || !baseUnit || !packUnit || Number(packSize) < 1 || !!packErr || (type === "DILUENT" && !parent) || (type === "ANTIGEN" && supplyBad)}
            onClick={async () => {
              const ok = await run(
                "rpc_item_save",
                () => ({
                  p_id: item ? itemDb(item.id) : null,
                  p_name: name.trim(),
                  p_type: type,
                  p_parent_id: type === "DILUENT" && parent ? itemDb(parent) : null,
                  p_base_unit: baseUnit,
                  p_pack_unit: packUnit,
                  p_pack_size: Number(packSize),
                  p_is_active: true,
                  p_rules: type === "ANTIGEN" ? supplies.map((s) => ({ accessory_id: itemDb(s.itemId), qty: Number(s.qty), per: s.per })) : null,
                }),
                t("admin.savedName", { name }),
              );
              if (ok) onClose();
            }}
          >
            {busy && <Loader2 className="animate-spin" />}
            {t("action.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LotRow({ id, lot, expiry }: { id: string; lot: string; expiry: string }) {
  const { t } = useT();
  const { busy, run } = useRpc();
  const [editing, setEditing] = useState(false);
  const [l, setL] = useState(lot);
  const [e, setE] = useState(expiry);
  if (!editing) {
    return (
      <li className="flex items-center gap-2 px-3 py-2 text-sm">
        <span className="font-mono text-xs">{lot}</span>
        <span className="flex-1 text-muted-foreground">{date(expiry)}</span>
        <Button variant="ghost" size="icon-sm" aria-label={t("action.edit")} onClick={() => setEditing(true)}><Pencil /></Button>
        <Button variant="ghost" size="icon-sm" aria-label={t("action.delete")} disabled={busy} onClick={() => run("rpc_batch_delete", { p_id: Number(id) }, t("admin.deleted", { name: lot }))}>
          <Trash2 />
        </Button>
      </li>
    );
  }
  const lotErr = !l.trim() ? t("err.LOT_REQUIRED") : !e ? t("err.EXPIRY_REQUIRED") : null;
  return (
    <li className="flex flex-wrap items-center gap-2 px-3 py-2">
      <Input value={l} maxLength={40} onChange={(ev) => setL(ev.target.value.toUpperCase())} className="h-8 w-36 font-mono text-xs" aria-label={t("col.lot")} aria-invalid={!l.trim() || undefined} />
      <Input type="date" value={e} onChange={(ev) => setE(ev.target.value)} className="h-8 w-40" aria-label={t("col.expiry")} aria-invalid={!e || undefined} />
      <Button size="sm" disabled={busy || !!lotErr} onClick={async () => (await run("rpc_batch_update", { p_id: Number(id), p_lot: l.trim(), p_expiry: e }, t("admin.savedName", { name: l }))) && setEditing(false)}>
        {t("action.save")}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>{t("action.cancel")}</Button>
      <FieldError className="basis-full">{lotErr}</FieldError>
    </li>
  );
}

/* ================= Users ================= */
const initials = (n: string) => n.split(" ").map((p) => p[0]).join("").slice(0, 2);
const LEVEL_FOR = { ADMIN: "REGION", REGION: "REGION", DCC: "DCC", FACILITY: "FACILITY" } as const;
/** same rule as rpc_profile_update and /api/admin/users */
const PHONE_RE = /^\+?[0-9 ()-]{6,20}$/;

/* ---------- password strength ---------- */
const PW_RULES = [
  { key: "pw.rLen", test: (p: string) => p.length >= 8 },
  { key: "pw.rCase", test: (p: string) => /[a-z]/.test(p) && /[A-Z]/.test(p) },
  { key: "pw.rNum", test: (p: string) => /\d/.test(p) },
  { key: "pw.rSym", test: (p: string) => /[^A-Za-z0-9]/.test(p) },
] as const;
const PW_LEVELS = [
  { key: "pw.weak", bar: "bg-destructive", text: "text-destructive" },
  { key: "pw.fair", bar: "bg-warning", text: "text-warning" },
  { key: "pw.good", bar: "bg-primary", text: "text-brand" },
  { key: "pw.strong", bar: "bg-success", text: "text-success" },
] as const;
/** 0 weak, 1 fair, 2 good, 3 strong. Under 8 characters is always weak. */
function pwScore(p: string) {
  if (p.length < 8) return 0;
  const passed = PW_RULES.filter((r) => r.test(p)).length + (p.length >= 12 ? 1 : 0);
  return passed >= 5 ? 3 : passed >= 4 ? 2 : passed >= 3 ? 1 : 0;
}
/** strong enough to save: 8+ characters and at least Fair */
const pwOk = (p: string) => pwScore(p) >= 1;

function PasswordField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  const { t } = useT();
  const [show, setShow] = useState(false);
  const score = pwScore(value);
  const level = PW_LEVELS[score];
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          type={show ? "text" : "password"}
          autoComplete="new-password"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-describedby={`${id}-strength`}
          className="pr-10"
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
          onClick={() => setShow((s) => !s)}
          aria-label={show ? t("auth.hide") : t("auth.show")}
        >
          {show ? <EyeOff /> : <Eye />}
        </Button>
      </div>
      <div id={`${id}-strength`} aria-live="polite" className="grid gap-2">
        <div className="flex items-center gap-3">
          <div className="grid flex-1 grid-cols-4 gap-1" aria-hidden>
            {PW_LEVELS.map((_, i) => (
              <span key={i} className={cn("h-1 rounded-full bg-muted transition-colors", value && i <= score && level.bar)} />
            ))}
          </div>
          <span className={cn("w-14 text-right text-xs font-medium", value ? level.text : "text-muted-foreground")}>
            {value ? t(level.key) : t("pw.strength")}
          </span>
        </div>
        <ul className="grid gap-1 text-xs sm:grid-cols-2">
          {PW_RULES.map((r) => {
            const ok = r.test(value);
            return (
              <li key={r.key} className={cn("flex items-center gap-1.5", ok ? "text-success" : "text-muted-foreground")}>
                {ok ? <Check className="size-3.5" aria-hidden /> : <span className="mx-1 size-1.5 rounded-full bg-current opacity-50" aria-hidden />}
                {t(r.key)}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

export function UsersScreen() {
  const { t } = useT();
  const admin = useAdmin();
  const { user: me, reload } = useSession();
  const [edit, setEdit] = useState<User | "new" | null>(null);
  const [pw, setPw] = useState<User | null>(null);
  const [del, setDel] = useState<User | null>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const { filters, setFilters, pass } = useFilters();
  if (!admin) return <NoAccess />;
  const activeOf = (u: User) => (u.active ? "active" : "inactive");
  const placeOf = (u: User) => locById(u.locationId)?.name ?? "—";
  const list = users.filter(
    (u) =>
      `${u.name} ${u.email} ${u.phone} ${locById(u.locationId)?.name ?? ""}`.toLowerCase().includes(q.toLowerCase()) &&
      pass("role", u.role) &&
      pass("status", activeOf(u)) &&
      pass("place", placeOf(u)),
  );
  const groups: FilterGroup[] = [
    { id: "role", label: t("filter.role"), options: optionsOf(users, (u) => u.role, (v) => t(`role.${v}`), ["ADMIN", "REGION", "DCC", "FACILITY"]) },
    { id: "status", label: t("filter.status"), options: optionsOf(users, activeOf, (v) => t(`admin.${v}`), ["active", "inactive"]) },
    { id: "place", label: t("filter.place"), options: optionsOf(users, placeOf, (v) => v) },
  ];
  return (
    <div>
      <PageHeader title={t("nav.users")} description={t("admin.usersSub")} actions={<Button onClick={() => setEdit("new")}><Plus /> {t("admin.newUser")}</Button>} />
      <Card className="gap-0 py-0">
        <div className="flex items-center gap-2 border-b p-3 sm:px-4">
          <div className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("admin.searchUsers")} aria-label={t("admin.searchUsers")} className="pl-8" />
          </div>
          <FilterMenu groups={groups} value={filters} onChange={setFilters} />
        </div>
        <Paged rows={list}>{(page) => (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>{t("col.name")}</TableHead>
              <TableHead className="hidden lg:table-cell">{t("col.role")}</TableHead>
              <TableHead className="hidden xl:table-cell">{t("col.place")}</TableHead>
              <TableHead className="hidden sm:table-cell">{t("col.status")}</TableHead>
              <ActionsHead icons={3} />
            </TableRow>
          </TableHeader>
          <TableBody>
            {page.map((u) => (
              <TableRow key={u.id}>
                <TableCell>
                  <div className="flex items-center gap-3">
                    <Avatar className="size-8"><AvatarFallback className="text-xs">{initials(u.name)}</AvatarFallback></Avatar>
                    <div className="max-w-[11rem] min-w-0 sm:max-w-xs">
                      <p className="truncate font-medium">{u.name}{u.id === me?.id && <span className="ml-2 text-xs font-normal text-muted-foreground">({t("admin.you")})</span>}</p>
                      <p className="truncate text-xs text-muted-foreground">{u.email}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 lg:hidden">
                        <span className="text-xs text-muted-foreground">{roleLabel(t, u.role, locById(u.locationId))}</span>
                        <span className="inline-flex sm:hidden">{u.active ? <StatusBadge tone="success">{t("admin.active")}</StatusBadge> : <StatusBadge>{t("admin.inactive")}</StatusBadge>}</span>
                      </div>
                    </div>
                  </div>
                </TableCell>
                <TableCell className="hidden lg:table-cell">{roleLabel(t, u.role, locById(u.locationId))}</TableCell>
                <TableCell className="hidden text-muted-foreground xl:table-cell">{locById(u.locationId)?.name}</TableCell>
                <TableCell className="hidden sm:table-cell">{u.active ? <StatusBadge tone="success">{t("admin.active")}</StatusBadge> : <StatusBadge>{t("admin.inactive")}</StatusBadge>}</TableCell>
                <TableCell>
                  <RowActions>
                    <RowAction label={t("action.edit")} onClick={() => setEdit(u)}><Pencil /></RowAction>
                    <RowAction label={t("admin.resetPw")} onClick={() => setPw(u)}><KeyRound /></RowAction>
                    {u.id !== me?.id && (
                      <RowAction label={t("action.delete")} danger onClick={() => setDel(u)}><Trash2 /></RowAction>
                    )}
                  </RowActions>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        )}</Paged>
      </Card>
      {edit && <UserDialog key={edit === "new" ? "new" : edit.id} user={edit === "new" ? undefined : edit} onClose={() => setEdit(null)} />}
      {pw && <PasswordDialog user={pw} onClose={() => setPw(null)} />}
      <ConfirmDelete
        open={!!del}
        busy={busy}
        title={t("admin.deleteTitle", { name: del?.name ?? "" })}
        body={t("admin.deleteUserBody")}
        onCancel={() => setDel(null)}
        onConfirm={async () => {
          if (!del) return;
          setBusy(true);
          const err = await usersApi("DELETE", { id: del.id });
          setBusy(false);
          if (err) return toast.error(errText(t, err));
          toast.success(t("admin.deleted", { name: del.name }));
          setDel(null);
          await reload();
        }}
      />
    </div>
  );
}

function UserDialog({ user, onClose }: { user?: User; onClose: () => void }) {
  const { t } = useT();
  const { reload } = useSession();
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(user?.name ?? "");
  const [email, setEmail] = useState(user?.email ?? "");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState(user?.phone ?? "");
  const [role, setRole] = useState<User["role"] | "">(user?.role ?? "");
  const [placeId, setPlaceId] = useState(user?.locationId ?? "");
  const [active, setActive] = useState(user?.active ?? true);
  const places = role ? locations.filter((l) => l.level === LEVEL_FOR[role] && l.active) : [];
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const emailTaken = users.some((x) => x.id !== user?.id && x.email === email);
  const phoneOk = !phone.trim() || PHONE_RE.test(phone.trim());
  const nameErr = name.length > 0 && name.trim().length < 3 ? t("val.nameMin", { n: 3 }) : null;
  const placeOk = !!placeId && places.some((p) => p.id === placeId);
  const valid = name.trim().length >= 3 && emailOk && !emailTaken && phoneOk && !!role && placeOk && (user || pwOk(password));

  async function save() {
    setBusy(true);
    let err: { message?: string } | null = null;
    try {
      if (!user) {
        err = await usersApi("POST", {
          email, password, full_name: name.trim(), phone: phone.trim(), role, location_id: locDb(placeId), is_active: active,
        });
      } else {
        const { error } = await supabaseBrowser().rpc("rpc_profile_update", {
          p_id: user.id, p_full_name: name, p_phone: phone, p_role: role, p_location_id: locDb(placeId), p_is_active: active,
        });
        err = error;
        if (!err && email !== user.email) err = await usersApi("PATCH", { id: user.id, email });
      }
    } catch (e) {
      setBusy(false);
      return toast.error(thrownText(t, e));
    }
    setBusy(false);
    if (err) return toast.error(errText(t, err));
    toast.success(user ? t("admin.userSaved", { name }) : t("admin.userCreated", { name, email }));
    onClose();
    await reload();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{user ? user.name : t("admin.newUser")}</DialogTitle>
          <DialogDescription>{t("admin.userSub")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-6">
          <section className="grid gap-4">
            <h3 className="text-[13px] font-semibold text-foreground">{t("admin.secAccount")}</h3>
            <div className="grid items-start gap-4 sm:grid-cols-2">
              <div className="grid content-start gap-2">
                <Label htmlFor="u-name">{t("col.name")}</Label>
                <Input id="u-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoComplete="off" aria-invalid={!!nameErr || undefined} />
                <FieldError>{nameErr}</FieldError>
              </div>
              <div className="grid content-start gap-2">
                <Label htmlFor="u-phone">{t("admin.phoneOptional")}</Label>
                <Input id="u-phone" type="tel" inputMode="tel" value={phone} maxLength={20} onChange={(e) => setPhone(e.target.value)} placeholder="+252 61 …" aria-invalid={!phoneOk || undefined} />
                <FieldError>{phoneOk ? null : t("val.phone")}</FieldError>
              </div>
              <div className="grid content-start gap-2 sm:col-span-2">
                <Label htmlFor="u-email">{t("auth.email")}</Label>
                <Input id="u-email" type="email" inputMode="email" autoCapitalize="none" spellCheck={false} value={email}
                  onChange={(e) => setEmail(e.target.value.toLowerCase().replace(/\s/g, ""))}
                  aria-invalid={(email.length > 0 && (!emailOk || emailTaken)) || undefined} />
                <p className={cn("text-xs", email && (!emailOk || emailTaken) ? "text-destructive" : "text-muted-foreground")}>
                  {emailTaken ? t("admin.emailTaken") : t("admin.emailHint")}
                </p>
              </div>
              {!user && (
                <div className="sm:col-span-2">
                  <PasswordField id="u-pw" label={t("admin.firstPassword")} value={password} onChange={setPassword} />
                </div>
              )}
            </div>
          </section>

          <Separator />

          <section className="grid gap-4">
            <h3 className="text-[13px] font-semibold text-foreground">{t("admin.secAccess")}</h3>
            <div className="grid items-start gap-4 sm:grid-cols-2">
              <div className="grid content-start gap-2">
                <Label>{t("col.role")}</Label>
                <Select value={role} onValueChange={(v) => { setRole(v as User["role"]); setPlaceId(""); }}>
                  <SelectTrigger className="w-full" aria-label={t("col.role")}><SelectValue placeholder={t("pick.role")} /></SelectTrigger>
                  <SelectContent>{(["ADMIN", "REGION", "DCC", "FACILITY"] as const).map((r) => <SelectItem key={r} value={r}>{t(`role.${r}`)}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="grid content-start gap-2">
                <Label>{t("col.place")}</Label>
                <Select value={placeId} onValueChange={setPlaceId} disabled={!role}>
                  <SelectTrigger className="w-full" aria-label={t("col.place")}><SelectValue placeholder={t("admin.pickPlace")} /></SelectTrigger>
                  <SelectContent>{places.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
                </Select>
                {role && !placeOk ? <FieldError>{t("val.pickPlace")}</FieldError> : <p className="text-xs text-muted-foreground">{t("admin.placeHint")}</p>}
              </div>
            </div>
            <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-sm font-medium">{t("col.status")}</p>
                <p className="text-xs text-muted-foreground">{t(active ? "admin.statusActiveHint" : "admin.statusInactiveHint")}</p>
              </div>
              <ToggleGroup type="single" variant="outline" size="sm" value={active ? "ACTIVE" : "INACTIVE"} onValueChange={(v) => v && setActive(v === "ACTIVE")} aria-label={t("col.status")}>
                <ToggleGroupItem value="ACTIVE" className="gap-2 px-3"><span className="size-2 rounded-full bg-success" aria-hidden />{t("admin.active")}</ToggleGroupItem>
                <ToggleGroupItem value="INACTIVE" className="gap-2 px-3"><span className="size-2 rounded-full bg-muted-foreground" aria-hidden />{t("admin.inactive")}</ToggleGroupItem>
              </ToggleGroup>
            </div>
          </section>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("action.cancel")}</Button>
          <Button disabled={!valid || busy} onClick={save}>
            {busy && <Loader2 className="animate-spin" />}
            {user ? t("action.save") : t("admin.createAccount")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PasswordDialog({ user, onClose }: { user: User; onClose: () => void }) {
  const { t } = useT();
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("admin.resetPw")}</DialogTitle>
          <DialogDescription>{t("admin.resetSub", { name: user.name })}</DialogDescription>
        </DialogHeader>
        <PasswordField id="new-pw" label={t("admin.newPassword")} value={pw} onChange={setPw} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("action.cancel")}</Button>
          <Button
            disabled={busy || !pwOk(pw)}
            onClick={async () => {
              setBusy(true);
              const err = await usersApi("PATCH", { id: user.id, password: pw });
              setBusy(false);
              if (err) return toast.error(errText(t, err));
              toast.success(t("admin.resetDone", { name: user.name }));
              onClose();
            }}
          >
            {busy && <Loader2 className="animate-spin" />}
            {t("admin.setPassword")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ================= Month closing ================= */
/**
 * Active facilities that miss usage on at least one day of the month, from its first day to its last
 * (or to today for the running month). null while loading.
 */
function useMissingUsage(period: string) {
  const { version } = useSession();
  const [res, setRes] = useState<{ key: string; n: number | null }>({ key: "", n: null });
  const key = `${period}|${version}`;
  useEffect(() => {
    let alive = true;
    const start = `${period}-01`;
    const [y, m] = period.split("-").map(Number);
    const monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const end = monthEnd < TODAY ? monthEnd : TODAY;
    const days = end < start ? 0 : Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1;
    const facilities = locations.filter((l) => l.level === "FACILITY" && l.active).map((l) => l.id);
    (async () => {
      const seen = new Map<string, Set<string>>();
      const page = 1000;
      for (let from = 0; ; from += page) {
        const { data, error } = await supabaseBrowser()
          .from("stock_transactions")
          .select("from_location_id, tran_date")
          .eq("type", "USAGE")
          .neq("status", "CANCELLED")
          .gte("tran_date", start)
          .lte("tran_date", end)
          .order("id")
          .range(from, from + page - 1);
        if (error) {
          if (alive) setRes({ key, n: null });
          return;
        }
        for (const r of data ?? []) {
          const id = String(r.from_location_id);
          if (!seen.has(id)) seen.set(id, new Set());
          seen.get(id)!.add(String(r.tran_date).slice(0, 10));
        }
        if (!data || data.length < page) break;
      }
      if (alive) setRes({ key, n: days ? facilities.filter((id) => (seen.get(id)?.size ?? 0) < days).length : 0 });
    })();
    return () => {
      alive = false;
    };
  }, [period, key]);
  return res.key === key ? res.n : null;
}

export function PeriodsScreen() {
  const { t } = useT();
  const admin = useAdmin();
  const { busy, run } = useRpc();
  const [confirm, setConfirm] = useState(false);
  const [reopen, setReopen] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const current = TODAY.slice(0, 7);
  const list = periods.some((p) => p.period === current) ? periods : [{ period: current, status: "OPEN" as const }, ...periods];
  const open = list.filter((p) => p.status === "OPEN").map((p) => p.period).sort();
  const target = open[0] ?? current;
  const missing = useMissingUsage(target);
  if (!admin) return <NoAccess />;
  const inTransit = transfers.filter((x) => x.status === "DISPATCHED").length;
  const month = monthLabel(target);
  const checks = [
    {
      ok: missing === 0,
      text: missing === null ? t("close.missingLoading", { month }) : t("close.missing", { n: missing, month }),
    },
    { ok: inTransit === 0, text: t("close.transit", { n: inTransit }) },
  ];
  return (
    <div>
      <PageHeader title={t("nav.periods")} description={t("close.sub")} />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Card>
          <CardHeader>
            <CardTitle>{t("close.checklist", { month })}</CardTitle>
            <CardDescription>{t("close.checklistSub")}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y rounded-lg border">
              {checks.map((c, i) => (
                <li key={i} className="flex items-start gap-3 px-4 py-3 text-sm">
                  {c.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-label="ok" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-label="warning" />}
                  <span>{c.text}</span>
                </li>
              ))}
            </ul>
          </CardContent>
          <CardFooter className="flex-wrap gap-3 border-t pt-6">
            <Button disabled={!open.length} onClick={() => setConfirm(true)}><Lock /> {t("close.close", { month })}</Button>
            <span className="text-xs text-muted-foreground">{t("close.warnNote")}</span>
          </CardFooter>
        </Card>
        <Card className="gap-0 pb-0">
          <CardHeader className="border-b pb-4"><CardTitle className="text-base">{t("close.history")}</CardTitle></CardHeader>
          <ul className="divide-y">
            {list.map((p) => (
              <li key={p.period} className="flex items-center gap-3 px-6 py-3">
                {p.status === "CLOSED" ? <Lock className="size-4 text-muted-foreground" aria-hidden /> : <LockOpen className="size-4 text-warning" aria-hidden />}
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{monthLabel(p.period)}</span>
                  {"closedAt" in p && p.closedAt && <span className="text-xs text-muted-foreground">{t("close.by", { name: ("closedBy" in p && p.closedBy) || "—", at: dateTime(p.closedAt) })}</span>}
                </span>
                {p.status === "CLOSED" ? (
                  <Button size="sm" variant="ghost" onClick={() => { setReopen(p.period); setReason(""); }}>{t("close.reopen")}</Button>
                ) : (
                  <StatusBadge tone="warning">{t("rep.open")}</StatusBadge>
                )}
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Dialog open={confirm} onOpenChange={setConfirm}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("close.confirmTitle", { month })}</DialogTitle>
            <DialogDescription>{t("close.confirmBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(false)}>{t("action.cancel")}</Button>
            <Button variant="destructive" disabled={busy}
              onClick={async () => (await run("rpc_period_close", { p_period: target }, t("close.done", { month }))) && setConfirm(false)}>
              {busy && <Loader2 className="animate-spin" />}
              {t("close.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!reopen} onOpenChange={(o) => !o && setReopen(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("close.reopenTitle", { month: reopen ? monthLabel(reopen) : "" })}</DialogTitle>
            <DialogDescription>{t("close.reopenNote")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="reopen-reason">{t("close.reason")}</Label>
            <Textarea id="reopen-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} aria-invalid={(reason.length > 0 && reason.trim().length < 5) || undefined} />
            <FieldError>{reason.length > 0 && reason.trim().length < 5 ? t("val.reasonMin", { n: 5 }) : null}</FieldError>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReopen(null)}>{t("action.cancel")}</Button>
            <Button disabled={busy || reason.trim().length < 5}
              onClick={async () => reopen && (await run("rpc_period_reopen", { p_period: reopen, p_reason: reason }, t("close.reopened", { month: monthLabel(reopen) }))) && setReopen(null)}>
              {busy && <Loader2 className="animate-spin" />}
              {t("close.reopen")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ================= Audit ================= */
const auditTone = (action: string) => (/cancel|delete/.test(action) ? "danger" : action.includes("close") ? "info" : "neutral") as "danger" | "info" | "neutral";

function auditCsv(list: typeof audit) {
  const esc = (s: string) => csvCell(s);
  const head = ["when", "name", "email", "role", "location", "action", "record", "record_id", "detail"];
  const body = list.map((a) => {
    const u = users.find((x) => x.id === a.userId);
    return [a.at, a.user, u?.email ?? "", u?.role ?? "", u ? (locById(u.locationId)?.name ?? "") : "", a.action, a.targetLabel, a.target, a.detail].map(esc).join(",");
  });
  const blob = new Blob(["﻿" + [head.join(","), ...body].join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function AuditWho({ userId, name }: { userId: string; name: string }) {
  const { t } = useT();
  const u = users.find((x) => x.id === userId);
  const loc = u ? locById(u.locationId) : undefined;
  return (
    <div className="flex min-w-0 flex-col">
      <span className="truncate font-medium">{u?.email ?? name}</span>
      {u && <span className="truncate text-xs text-muted-foreground">{roleLabel(t, u.role, loc)}{loc ? ` · ${loc.name}` : ""}</span>}
    </div>
  );
}

export function AuditScreen() {
  const { t } = useT();
  const admin = useAdmin();
  const [filter, setFilter] = useState("all");
  const [person, setPerson] = useState("all");
  const [q, setQ] = useState("");
  if (!admin) return <NoAccess />;
  const actions = [...new Set(audit.map((a) => a.action))].sort();
  const people = [...new Map(audit.filter((a) => a.userId).map((a) => [a.userId, a.user])).entries()].sort((x, y) => x[1].localeCompare(y[1]));
  const needle = q.trim().toLowerCase();
  const list = audit.filter((a) => {
    if (filter !== "all" && a.action !== filter) return false;
    if (person !== "all" && a.userId !== person) return false;
    if (!needle) return true;
    const u = users.find((x) => x.id === a.userId);
    return `${a.user} ${u?.email ?? ""} ${a.action} ${a.targetLabel} ${a.target} ${a.detail}`.toLowerCase().includes(needle);
  });
  const todayKey = new Date().toDateString();
  const todayCount = list.filter((a) => new Date(a.at).toDateString() === todayKey).length;
  const peopleCount = new Set(list.map((a) => a.userId)).size;
  return (
    <div>
      <PageHeader title={t("nav.audit")} description={t("audit.sub")} />
      <Card className="gap-0 py-0">
        <div className="flex flex-wrap items-center gap-2 border-b p-4">
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("audit.search")} aria-label={t("audit.search")} className="h-8 pl-8" />
          </div>
          <Select value={person} onValueChange={setPerson}>
            <SelectTrigger size="sm" className="w-44" aria-label={t("audit.person")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("audit.allPeople")}</SelectItem>
              {people.map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={filter} onValueChange={setFilter}>
            <SelectTrigger size="sm" className="w-52" aria-label={t("audit.action")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t("audit.all")}</SelectItem>
              {actions.map((a) => <SelectItem key={a} value={a} className="font-mono text-xs">{a}</SelectItem>)}
            </SelectContent>
          </Select>
          <div className="flex items-center gap-3 sm:ml-auto">
            <span className="text-xs text-muted-foreground tabular-nums">
              {t("audit.count", { n: String(list.length) })} · {t("audit.people", { n: String(peopleCount) })} · {t("audit.today", { n: String(todayCount) })}
            </span>
            <Button variant="outline" size="sm" disabled={list.length === 0} onClick={() => auditCsv(list)}>
              <Download />{t("audit.export")}
            </Button>
          </div>
        </div>
        {list.length === 0 ? (
          <EmptyState title={t("audit.empty")} />
        ) : (
          <Paged rows={list} initial={20}>{(page) => (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t("audit.when")}</TableHead>
                <TableHead className="hidden lg:table-cell">{t("audit.who")}</TableHead>
                <TableHead className="hidden lg:table-cell">{t("audit.action")}</TableHead>
                <TableHead className="hidden xl:table-cell">{t("audit.target")}</TableHead>
                <TableHead>{t("audit.detail")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.map((a, i) => (
                <TableRow key={`${a.at}-${i}`}>
                  <TableCell className="align-top">
                    <span className="block max-w-[8.5rem] text-xs text-muted-foreground sm:max-w-none sm:text-sm sm:whitespace-nowrap">{dateTime(a.at)}</span>
                    <div className="mt-1.5 max-w-[11rem] lg:hidden"><AuditWho userId={a.userId} name={a.user} /></div>
                    <StatusBadge tone={auditTone(a.action)} dot={false} className="mt-1 h-auto max-w-[8.5rem] font-mono text-[11px] break-all whitespace-normal lg:hidden">{a.action}</StatusBadge>
                  </TableCell>
                  <TableCell className="hidden max-w-[16rem] align-top lg:table-cell"><AuditWho userId={a.userId} name={a.user} /></TableCell>
                  <TableCell className="hidden align-top lg:table-cell">
                    <StatusBadge tone={auditTone(a.action)} dot={false} className="font-mono text-[11px]">{a.action}</StatusBadge>
                  </TableCell>
                  <TableCell className="hidden max-w-[14rem] align-top whitespace-normal xl:table-cell">
                    <span className="block font-medium break-words">{a.targetLabel}</span>
                    {a.targetLabel !== a.target && <span className="block font-mono text-[11px] break-all text-muted-foreground">{a.target}</span>}
                  </TableCell>
                  <TableCell className="min-w-[6rem] align-top whitespace-normal">
                    <span className="block font-medium break-words xl:hidden">{a.targetLabel}</span>
                    <div className="flex flex-wrap gap-1">
                      {a.fields.map((f) => (
                        <span key={f.key} className="inline-flex max-w-full items-baseline gap-1 rounded-md bg-muted px-1.5 py-0.5 text-xs [overflow-wrap:anywhere]">
                          <span className="text-muted-foreground">{f.key}</span>
                          <span className="font-medium">{f.value}</span>
                        </span>
                      ))}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          )}</Paged>
        )}
      </Card>
    </div>
  );
}

// keep helper exported names stable for other modules
export type { T };
