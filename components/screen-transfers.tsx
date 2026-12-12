"use client";
import { useSearchParams } from "next/navigation";
import { useState, type CSSProperties, type ReactNode } from "react";
import { ArrowRightLeft, Check, Copy, Inbox, Loader2, PackageCheck, Pencil, Plus, Search, Send, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { supabaseBrowser } from "@/lib/supabase/client";
import { itemDb, locDb } from "@/lib/live";
import { errText, thrownText } from "@/lib/errors";
import { readStored, writeStored } from "@/lib/store";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import {
  fefoLot, incomingFor, lotsOf, myRequests, requestsToApprove, sendTargets, transfersInScope,
} from "@/lib/data";
import {
  regionId, antigens, batchById, batches, childrenOf, daysUntil, followTotals, isTiedDiluent, itemById, items, locById, placeKind, receipts, transfers, TODAY,
  type Receipt, type StockRequest, type Transfer,
} from "@/lib/model";
import { date, dateTime, num } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { EmptyState, FieldError, PageHeader, StatusBadge, VialDoseInput, toCount, type Tone } from "./common";
import { ActionsHead, FilterMenu, Paged, RowAction, RowActions, optionsOf, useFilters, type FilterGroup } from "./data-table";
import { AllRequestsCard, DeleteDialog, EditReceiptDialog, EditTransferDialog } from "./manage-dialogs";
import { VVM } from "./vvm";

type Tab = "incoming" | "requests" | "send" | "receive" | "history";

export default function TransfersScreen() {
  const { location, can } = useSession();
  const { t } = useT();
  const params = useSearchParams();
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [tab, setTab] = useState<Tab>((params.get("tab") as Tab) || "incoming");
  if (!location) return null;

  const isRegion = location.id === regionId();
  const incoming = incomingFor(location.id).filter((x) => !confirmed.includes(x.id));
  const approvals = requestsToApprove(location.id);

  const tabs: { id: Tab; label: string; count?: number; show: boolean }[] = [
    { id: "incoming", label: t("tr.incoming"), count: incoming.length, show: !isRegion },
    { id: "requests", label: t("tr.requests"), count: approvals.length, show: true },
    { id: "send", label: t("tr.send"), show: can("transfer.create") },
    { id: "receive", label: t("tr.receive"), show: can("receive.create") },
    { id: "history", label: t("tr.history"), show: true },
  ];
  const visible = tabs.filter((x) => x.show);
  const current = visible.some((x) => x.id === tab) ? tab : visible[0].id;

  return (
    <div>
      <PageHeader title={t("tr.title")} description={t("tr.sub")} />
      <Tabs value={current} onValueChange={(v) => setTab(v as Tab)}>
        <div className="mb-5">
          <TabsList className="w-full flex-wrap justify-start group-data-[orientation=horizontal]/tabs:h-auto lg:w-fit lg:flex-nowrap lg:group-data-[orientation=horizontal]/tabs:h-9">
            {visible.map((x) => (
              <TabsTrigger key={x.id} value={x.id} className="gap-1.5">
                {x.label}
                {!!x.count && <Badge variant="secondary" className="h-5 min-w-5 rounded-full px-1.5 tabular">{x.count}</Badge>}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="incoming"><IncomingTab list={incoming} onConfirm={(id) => setConfirmed((c) => [...c, id])} /></TabsContent>
        <TabsContent value="requests"><Requests /></TabsContent>
        <TabsContent value="send"><SendTab /></TabsContent>
        <TabsContent value="receive"><ReceiveTab /></TabsContent>
        <TabsContent value="history"><History /></TabsContent>
      </Tabs>
    </div>
  );
}

/* ---------------- Incoming + confirm ---------------- */
function Incoming({ list, onConfirm }: { list: Transfer[]; onConfirm: (id: string) => void }) {
  const { t } = useT();
  const [open, setOpen] = useState<Transfer | null>(null);
  if (list.length === 0)
    return <Card><EmptyState icon={PackageCheck} title={t("in.emptyTitle")} description={t("in.emptySub")} /></Card>;
  return (
    <div className="grid gap-4">
      {list.map((tr) => (
        <Card key={tr.id} className="gap-0 pb-0">
          <CardHeader className="border-b pb-4">
            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
              <span className="font-mono text-sm">{tr.ref}</span>
              <StatusBadge tone="warning">{t("status.DISPATCHED")}</StatusBadge>
              {tr.kind === "REDISTRIBUTION" && <StatusBadge dot={false}>{t("tr.redistribution")}</StatusBadge>}
            </CardTitle>
            <CardDescription>{t("in.from", { place: locById(tr.fromId).name, by: tr.by, at: dateTime(tr.dispatchedAt) })}</CardDescription>
            <CardAction>
              <Button size="sm" onClick={() => setOpen(tr)}><PackageCheck /> {t("in.confirm")}</Button>
            </CardAction>
          </CardHeader>
          <LinesTable tr={tr} />
        </Card>
      ))}
      {open && <ConfirmDialog tr={open} onClose={() => setOpen(null)} onDone={() => { onConfirm(open.id); setOpen(null); }} />}
    </div>
  );
}

function LinesTable({ tr }: { tr: Transfer }) {
  const { t } = useT();
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead>{t("col.item")}</TableHead>
          <TableHead>{t("col.lot")}</TableHead>
          <TableHead>{t("col.expiry")}</TableHead>
          <TableHead>{t("col.vials")}</TableHead>
          <TableHead>{t("col.doses")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {tr.lines.map((l, i) => {
          const it = itemById(l.itemId);
          const b = batchById(l.batchId);
          return (
            <TableRow key={i}>
              <TableCell className="font-medium">{it.name}</TableCell>
              <TableCell className="font-mono text-xs text-muted-foreground">{b.lot}</TableCell>
              <TableCell><VVM expiry={b.expiry} /></TableCell>
              <TableCell>{num(l.vials)}</TableCell>
              <TableCell className="text-muted-foreground">{num(l.vials * it.packSize)}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function ConfirmDialog({ tr, onClose, onDone }: { tr: Transfer; onClose: () => void; onDone: () => void }) {
  const { t } = useT();
  const { reload } = useSession();
  const [busy, setBusy] = useState(false);
  // the receiver only accepts: every line is taken in full, the sent quantity cannot be changed here
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("in.confirmTitle", { ref: tr.ref })}</DialogTitle>
          <DialogDescription>{t("in.confirmSub")}</DialogDescription>
        </DialogHeader>
        <ul className="divide-y rounded-lg border">
          {tr.lines.map((l, i) => {
            const it = itemById(l.itemId);
            return (
              <li key={i} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div>
                  <p className="font-medium">{it.name}</p>
                  <p className="font-mono text-xs text-muted-foreground">{batchById(l.batchId).lot}</p>
                </div>
                <div className="text-right">
                  <p className="font-medium tabular">{t("in.sent", { n: num(l.vials) })}</p>
                  <p className="text-xs text-muted-foreground tabular">{num(l.vials * it.packSize)} {t("col.doses").toLowerCase()}</p>
                </div>
              </li>
            );
          })}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("action.cancel")}</Button>
          <Button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const { error } = await supabaseBrowser().rpc("rpc_confirm", {
                p_txn: Number(tr.id),
                p_lines: tr.lines.map((l) => ({
                  line_id: l.lineId,
                  received_quantity: l.vials * itemById(l.itemId).packSize,
                  reason: null,
                })),
              });
              setBusy(false);
              if (error) return toast.error(errText(t, error));
              toast.success(t("in.done"));
              onDone();
              await reload();
            }}
          >
            {busy && <Loader2 className="animate-spin" />}
            {t("in.confirmAll")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------- Requests ---------------- */
const reqTone: Record<StockRequest["status"], Tone> = { PENDING: "warning", APPROVED: "success", PARTIALLY_APPROVED: "info", REJECTED: "danger", DISPATCHED: "neutral" };

function Requests() {
  const { location, can } = useSession();
  const { t } = useT();
  const [decided, setDecided] = useState<Record<string, StockRequest["status"]>>({});
  const [review, setReview] = useState<StockRequest | null>(null);
  const [creating, setCreating] = useState(false);
  const { filters, setFilters, pass } = useFilters();
  if (!location) return null;
  const toApprove = requestsToApprove(location.id).filter((r) => !decided[r.id]);
  const mineAll = myRequests(location.id);
  const mine = mineAll.filter((r) => pass("status", r.status) && pass("item", r.lines.map((l) => l.itemId)));
  const mineGroups: FilterGroup[] = [
    { id: "status", label: t("filter.status"), options: optionsOf(mineAll, (r) => r.status, (v) => t(`rq.status.${v}`), ["PENDING", "APPROVED", "PARTIALLY_APPROVED", "REJECTED", "DISPATCHED"]) },
    {
      id: "item",
      label: t("filter.item"),
      options: [...new Set(mineAll.flatMap((r) => r.lines.map((l) => l.itemId)))]
        .map((id) => ({ value: id, label: itemById(id).name, n: mineAll.filter((r) => r.lines.some((l) => l.itemId === id)).length }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    },
  ];
  const canAsk = can("request.create") && !!location.parentId;

  return (
    <div className="grid gap-4">
      {can("request.approve") && (
        <Card className="gap-0 pb-0">
          <CardHeader className="border-b pb-4">
            <CardTitle>{t("rq.toApprove")}</CardTitle>
            <CardDescription>{t("rq.toApproveSub")}</CardDescription>
          </CardHeader>
          {toApprove.length === 0 ? (
            <EmptyState icon={Inbox} title={t("rq.noneToApprove")} className="py-8" />
          ) : (
            <ul className="divide-y">
              {toApprove.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-3 px-6 py-4">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{locById(r.fromId).name}</p>
                    <p className="text-xs text-muted-foreground"><span className="font-mono">{r.ref}</span> · {r.by} · {dateTime(r.requestedAt)}</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {r.lines.map((l) => (
                        <Badge key={l.itemId} variant="outline" className="font-normal">{itemById(l.itemId).name} <span className="text-muted-foreground tabular">×{l.vials}</span></Badge>
                      ))}
                    </div>
                  </div>
                  <Button size="sm" onClick={() => setReview(r)}>{t("rq.review")}</Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {/* the region store (and admin) has no place above it to ask, so its own-requests list is hidden */}
      {(canAsk || mineAll.length > 0) && (
      <Card className="gap-0 pb-0">
        <CardHeader className="border-b pb-4">
          <CardTitle>{t("rq.mine")}</CardTitle>
          <CardAction className="flex items-center gap-2">
            {mineAll.length > 0 && <FilterMenu groups={mineGroups} value={filters} onChange={setFilters} className="h-8" />}
            {canAsk && <Button size="sm" variant="outline" className="rounded-full" onClick={() => setCreating(true)}><Plus /> {t("rq.new")}</Button>}
          </CardAction>
        </CardHeader>
        {mineAll.length === 0 ? (
          <EmptyState icon={Inbox} title={t("rq.mineEmpty")} description={canAsk ? t("rq.mineEmptySub", { place: locById(location.parentId!).name }) : undefined} />
        ) : mine.length === 0 ? (
          <EmptyState icon={Search} title={t("table.noMatch")} />
        ) : (
          <Paged rows={mine}>{(page) => (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t("col.ref")}</TableHead>
                <TableHead>{t("col.items")}</TableHead>
                <TableHead>{t("col.requested")}</TableHead>
                <TableHead>{t("col.status")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-mono text-xs">{r.ref}</TableCell>
                  <TableCell className="text-sm">
                    {r.lines.map((l) => `${itemById(l.itemId).name} ${l.approvedVials !== undefined && l.approvedVials !== l.vials ? `${l.approvedVials}/${l.vials}` : l.vials}`).join(", ")}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">{dateTime(r.requestedAt)}</TableCell>
                  <TableCell><StatusBadge tone={reqTone[r.status]}>{t(`rq.status.${r.status}`)}</StatusBadge></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          )}</Paged>
        )}
      </Card>
      )}

      {review && (
        <ReviewDialog
          req={review}
          onClose={() => setReview(null)}
          onDecide={(status) => {
            setDecided((d) => ({ ...d, [review.id]: status }));
            if (status === "REJECTED") toast(t(`rq.decided.${status}`, { ref: review.ref }));
            else toast.success(t(`rq.decided.${status}`, { ref: review.ref }));
            setReview(null);
          }}
        />
      )}
      {/* administrator and region store: every request in their area, with edit and delete */}
      {can("request.edit") && <AllRequestsCard />}
      <NewRequestDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function ReviewDialog({ req, onClose, onDecide }: { req: StockRequest; onClose: () => void; onDecide: (s: StockRequest["status"]) => void }) {
  const { t } = useT();
  const { location, reload } = useSession();
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState(req.lines.map((l) => l.vials));
  const lines = req.lines.map((l, i) => ({ item_id: itemDb(l.itemId), vials: approved[i] }));
  // the vaccines' diluent and supplies go with them: suggested from the approved vials, changeable
  const [fixed, setFixed] = useState<Record<string, number>>({});
  const suggested = followTotals(req.lines.map((l, i) => ({ antigenId: l.itemId, vials: approved[i] })));
  const shownFollow = [...followTotals(req.lines.map((l) => ({ antigenId: l.itemId, vials: 1 }))).entries()].filter(
    ([id]) => !req.lines.some((l) => l.itemId === id),
  );
  const followVials = (id: string) => fixed[id] ?? suggested.get(id)?.packs ?? 0;
  const extra = shownFollow.map(([id]) => ({ item_id: itemDb(id), vials: followVials(id) })).filter((x) => x.vials > 0);
  const haveVials = (itemId: string) => Math.floor(lotsOf(location!.id).filter((x) => x.itemId === itemId && daysUntil(x.expiry) >= 0).reduce((s, x) => s + x.doses, 0) / itemById(itemId).packSize);
  const followOver = shownFollow.some(([id]) => followVials(id) > haveVials(id));
  const mainOver = req.lines.some((l, i) => approved[i] > haveVials(l.itemId));
  const noneApproved = approved.every((a) => a === 0);
  // reject only marks the request; approve also sends the stock and adds it to the requester's store
  const decide = async (reject: boolean) => {
    setBusy(true);
    const sb = supabaseBrowser();
    const { data, error } = reject
      ? await sb.rpc("rpc_request_decide", { p_request: Number(req.id), p_lines: lines, p_reject: true })
      : await sb.rpc("rpc_request_approve_send", { p_request: Number(req.id), p_lines: lines, p_extra: extra });
    setBusy(false);
    if (error) return toast.error(errText(t, error));
    if (!reject) toast.success(t("rq.sentDone", { ref: String(data), place: locById(req.fromId).name }));
    onDecide(reject ? "REJECTED" : "DISPATCHED");
    await reload();
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("rq.reviewTitle", { place: locById(req.fromId).name })}</DialogTitle>
          <DialogDescription>{req.ref} · {req.by}</DialogDescription>
        </DialogHeader>
        {req.note && <blockquote className="rounded-lg border-l-2 border-primary bg-muted/50 px-3 py-2 text-sm">{req.note}</blockquote>}
        <div className="divide-y">
          {req.lines.map((l, i) => {
            // only lots in date are sent (rpc_request_approve_send), so only they count
            const avail = haveVials(l.itemId);
            return (
              <div key={i} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-medium">{itemById(l.itemId).name}</p>
                  <p className="text-xs text-muted-foreground">{t("rq.askedFor", { n: l.vials })} · {t("rq.youHave", { n: num(avail) })}</p>
                </div>
                <div className="grid justify-items-end gap-1">
                  <VialDoseInput itemId={l.itemId} value={approved[i]} max={avail} onChange={(v) => setApproved((a) => a.map((x, j) => (j === i ? v : x)))} />
                  {approved[i] > avail && <FieldError>{t("val.overStock", { n: num(avail) })}</FieldError>}
                </div>
              </div>
            );
          })}
          {shownFollow.map(([id, f]) => {
            const have = haveVials(id);
            const v = followVials(id);
            return (
              <div key={id} className="flex flex-wrap items-center justify-between gap-3 bg-muted/30 py-3 pl-3">
                <div className="min-w-0">
                  <p className="font-medium">{itemById(id).name}</p>
                  <p className={cn("text-xs", v > have ? "text-destructive" : "text-muted-foreground")}>
                    {t("follow.with", { items: f.from.map((x) => itemById(x).name).join(", ") })} · {t("rq.youHave", { n: num(have) })}
                    {fixed[id] !== undefined && (
                      <button
                        type="button"
                        className="ml-1.5 text-brand hover:underline"
                        onClick={() => setFixed((x) => {
                          const n = { ...x };
                          delete n[id];
                          return n;
                        })}
                      >
                        {t("follow.changed")} · ↺
                      </button>
                    )}
                  </p>
                </div>
                <div className="grid justify-items-end gap-1">
                  <VialDoseInput itemId={id} value={v} max={have} onChange={(n) => setFixed((x) => ({ ...x, [id]: n }))} />
                  {v > have && <FieldError>{t("val.overStock", { n: num(have) })}</FieldError>}
                </div>
              </div>
            );
          })}
        </div>
        {noneApproved && <FieldError>{t("val.approveSome")}</FieldError>}
        <DialogFooter className="sm:justify-between">
          <Button variant="ghost" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => decide(true)}><X /> {t("rq.reject")}</Button>
          <Button disabled={busy || noneApproved || mainOver || followOver} onClick={() => decide(false)}>
            {busy ? <Loader2 className="animate-spin" /> : <Check />} {t("rq.approveSend")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NewRequestDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useT();
  const { location, reload } = useSession();
  const [busy, setBusy] = useState(false);
  // nothing is chosen up front: the user picks each item
  const [lines, setLines] = useState<{ itemId: string; vials: number }[]>([{ itemId: "", vials: 0 }]);
  const [note, setNote] = useState("");
  if (!location?.parentId) return null;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("rq.new")}</DialogTitle>
          <DialogDescription>{t("rq.newSub", { place: locById(location.parentId).name })}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="overflow-hidden rounded-md border">
            <div className="grid grid-cols-[minmax(0,1fr)_96px_72px_36px] gap-3 border-b bg-muted/40 px-3 py-2 text-xs font-medium text-muted-foreground">
              <span>{t("col.item")}</span>
              <span className="text-right">{t("col.vials")}</span>
              <span className="text-right">{t("col.doses")}</span>
              <span />
            </div>
            <ul className="divide-y">
              {lines.map((l, i) => (
                <li key={i} className="grid grid-cols-[minmax(0,1fr)_96px_72px_36px] items-center gap-3 px-3 py-2">
                  <Select value={l.itemId} onValueChange={(v) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, itemId: v } : x)))}>
                    <SelectTrigger className="w-full min-w-0" aria-label={t("col.item")}><SelectValue placeholder={t("pick.item")} /></SelectTrigger>
                    <SelectContent>{items.map((it) => <SelectItem key={it.id} value={it.id}>{it.name}</SelectItem>)}</SelectContent>
                  </Select>
                  <NumInput value={l.vials} label={`${itemById(l.itemId).name} ${t("col.vials")}`} onChange={(v) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, vials: v } : x)))} />
                  <span className="text-right text-sm tabular text-muted-foreground">{num(l.vials * itemById(l.itemId).packSize)}</span>
                  <RemoveLine disabled={lines.length < 2} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} />
                  {l.vials > 0 && !l.itemId && <FieldError className="col-span-4">{t("val.pickItem")}</FieldError>}
                  {!!l.itemId && l.vials <= 0 && lines.length > 1 && <FieldError className="col-span-4">{t("val.qtyPositive")}</FieldError>}
                </li>
              ))}
            </ul>
          </div>
          <Button variant="outline" className="justify-self-start" onClick={() => setLines((ls) => [...ls, { itemId: "", vials: 0 }])}><Plus /> {t("action.addLine")}</Button>
          <div className="grid gap-2">
            <Label htmlFor="rq-note">{t("rq.note")}</Label>
            <Textarea id="rq-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={t("rq.notePh")} rows={2} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("action.cancel")}</Button>
          <Button
            disabled={
              busy || !lines.some((l) => l.itemId && l.vials > 0) || lines.some((l) => l.vials > 0 && !l.itemId) ||
              (lines.length > 1 && lines.some((l) => l.itemId && l.vials <= 0))
            }
            onClick={async () => {
              // one line per item: the request keeps a single amount per item
              const byItem = new Map<string, number>();
              lines.forEach((l) => l.vials > 0 && byItem.set(l.itemId, (byItem.get(l.itemId) ?? 0) + l.vials));
              setBusy(true);
              let error: Parameters<typeof errText>[1];
              try {
                ({ error } = await supabaseBrowser().rpc("rpc_request_create", {
                  p_lines: [...byItem].map(([itemId, vials]) => ({ item_id: itemDb(itemId), vials })),
                  p_note: note.trim() || null,
                }));
              } catch (e) {
                setBusy(false);
                return toast.error(thrownText(t, e));
              }
              setBusy(false);
              if (error) return toast.error(errText(t, error));
              toast.success(t("rq.sent"));
              setLines([{ itemId: "", vials: 0 }]);
              setNote("");
              onClose();
              await reload();
            }}
          >
            {busy && <Loader2 className="animate-spin" />}
            {t("rq.send")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------- Shared form layout ----------------
   Every transfer form is built from the same parts so they look and behave alike:
   FormFields (who / where) → line header + LineRow (what) → FormFooter (totals + main action).
   All controls are the default h-9 height. */
const colsOf = (template: string) => ({ "--cols": template }) as CSSProperties;
// Item | Lot | Expiry or Available | Vials | Doses | remove
const LINE_COLS = colsOf("minmax(0,1.3fr) minmax(0,1.2fr) 150px 110px 90px 36px");

function FormFields({ children }: { children: ReactNode }) {
  return <div className="grid gap-4 border-b p-4 sm:grid-cols-2 sm:p-6 lg:grid-cols-3">{children}</div>;
}

function Field({ label, htmlFor, hint, error, className, children }: { label: string; htmlFor?: string; hint?: string; error?: string; className?: string; children: ReactNode }) {
  return (
    <div className={cn("grid content-start gap-2", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error ? <p className="text-xs text-destructive">{error}</p> : hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function ReadOnlyBox({ children }: { children: ReactNode }) {
  return <div className="flex h-9 items-center gap-2 rounded-md border border-dashed px-3 text-sm text-muted-foreground">{children}</div>;
}

function LinesHead({ cols, labels }: { cols: CSSProperties; labels: { text: string; end?: boolean }[] }) {
  return (
    <div style={cols} className="hidden gap-3 border-b bg-muted/40 px-4 py-2.5 text-xs font-medium text-muted-foreground sm:px-6 md:grid md:[grid-template-columns:var(--cols)]">
      {labels.map((l, i) => <span key={i} className={cn(l.end && "text-right")}>{l.text}</span>)}
    </div>
  );
}

function LineRow({ cols, className, children }: { cols: CSSProperties; className?: string; children: ReactNode }) {
  return <li style={cols} className={cn("grid grid-cols-2 items-center gap-3 px-4 py-3 sm:px-6 md:[grid-template-columns:var(--cols)]", className)}>{children}</li>;
}

/** One cell of a line. On phones it shows its own label; on wider screens the header row labels it. */
function Cell({ label, wide, end, className, children }: { label: string; wide?: boolean; end?: boolean; className?: string; children: ReactNode }) {
  return (
    <div className={cn("grid min-w-0 gap-1", wide && "col-span-2 md:col-span-1", end && "md:text-right", className)}>
      <span className="text-xs text-muted-foreground md:hidden">{label}</span>
      {children}
    </div>
  );
}

function NumInput({ id, value, onChange, max, label }: { id?: string; value: number; onChange: (v: number) => void; max?: number; label: string }) {
  return (
    <Input
      id={id}
      type="number"
      inputMode="numeric"
      min={0}
      aria-label={label}
      aria-invalid={(max !== undefined && value > max) || undefined}
      value={value || ""}
      placeholder="0"
      onChange={(e) => onChange(toCount(e.target.value))}
      onWheel={(e) => e.currentTarget.blur()}
      className="h-9 w-full text-right tabular"
    />
  );
}

function RemoveLine({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const { t } = useT();
  return (
    <Button variant="ghost" size="icon" className="col-span-2 justify-self-end text-muted-foreground hover:text-destructive md:col-span-1" disabled={disabled} onClick={onClick} aria-label={t("action.remove")}>
      <Trash2 />
    </Button>
  );
}

function FooterStat({ label, value, danger }: { label: string; value: ReactNode; danger?: boolean }) {
  return (
    <span className="whitespace-nowrap">
      <span className="text-muted-foreground">{label}</span>{" "}
      <span className={cn("font-medium tabular", danger ? "text-destructive" : "text-foreground")}>{value}</span>
    </span>
  );
}

/** Sticks to the bottom of the screen so the main button is always in reach, however long the form. */
function FormFooter({ left, stats, note, children }: { left?: ReactNode; stats: ReactNode; note?: string; children: ReactNode }) {
  return (
    <div className="sticky bottom-0 z-10 grid gap-2 rounded-b-xl border-t bg-card px-4 py-3 sm:px-6">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        {left}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm sm:ml-auto">{stats}</div>
        <div className="flex w-full gap-2 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none">{children}</div>
      </div>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

const packsOf = (itemId: string, doses: number) => Math.floor(doses / itemById(itemId).packSize);

/* ---------------- Send / redistribute ---------------- */
/** auto: a diluent or supply that follows the vaccines; manual: the user changed its number */
type SendLine = { itemId: string; batchId: string; vials: number; auto?: boolean; manual?: boolean };

/** the item cell of a line that follows vaccines: its name, which vaccines it goes with, and a way back to the suggested number */
function FollowLabel({ name, from, changed, onReset }: { name: string; from: string; changed: boolean; onReset: () => void }) {
  const { t } = useT();
  return (
    <div className="min-w-0 rounded-md bg-muted/40 px-2.5 py-1.5">
      <p className="truncate text-sm font-medium">{name}</p>
      <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span className="truncate">{t("follow.with", { items: from })}</span>
        {changed && (
          <button type="button" onClick={onReset} className="shrink-0 text-brand underline-offset-2 hover:underline" title={t("follow.reset")}>
            {t("follow.changed")} · ↺
          </button>
        )}
      </p>
    </div>
  );
}

function SendForm({ onDone }: { onDone?: () => void }) {
  const { location, can, reload } = useSession();
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"normal" | "redist">("normal");
  const targets = location ? sendTargets(location) : [];
  const [toId, setToId] = useState("");
  const [fromId, setFromId] = useState("");
  const [requestId, setRequestId] = useState("");
  const [lines, setLines] = useState<SendLine[]>([]);
  if (!location) return null;

  const sourceId = mode === "redist" ? fromId : location.id;
  const needsRequest = mode === "normal" && location.level === "DCC";
  const approvedReqs = childrenOf(location.id).flatMap((c) => myRequests(c.id)).filter((r) => r.fromId === toId && (r.status === "APPROVED" || r.status === "PARTIALLY_APPROVED"));
  const lotOptions = (itemId: string) => lotsOf(sourceId).filter((l) => l.itemId === itemId);
  const available = (l: SendLine) => packsOf(l.itemId, lotsOf(sourceId).find((x) => x.batchId === l.batchId)?.doses ?? 0);
  const stocked = items.filter((i) => !isTiedDiluent(i) && fefoLot(sourceId, i.id));

  // The vaccines' diluent and supplies (admin rules) follow as their own lines: shown, filled in from
  // the vaccine vials, and changeable. A line the user changed keeps its number.
  function follow(ls: SendLine[]): SendLine[] {
    const picked = ls.filter((l) => !l.auto && l.itemId && itemById(l.itemId).type === "ANTIGEN");
    const shown = followTotals(picked.map((l) => ({ antigenId: l.itemId, vials: Math.max(l.vials, 1) })));
    const need = followTotals(picked.map((l) => ({ antigenId: l.itemId, vials: l.vials })));
    const kept = ls
      .filter((l) => !l.auto || shown.has(l.itemId))
      .map((l) => (l.auto && !l.manual ? { ...l, vials: need.get(l.itemId)?.packs ?? 0 } : l));
    for (const id of shown.keys()) {
      if (kept.some((l) => l.itemId === id)) continue;
      kept.push({ itemId: id, batchId: fefoLot(sourceId, id)?.batchId ?? "", vials: need.get(id)?.packs ?? 0, auto: true });
    }
    return kept;
  }
  const followFrom = (itemId: string) =>
    (followTotals(lines.filter((l) => !l.auto && l.itemId).map((l) => ({ antigenId: l.itemId, vials: Math.max(l.vials, 1) }))).get(itemId)?.from ?? [])
      .map((id) => itemById(id).name)
      .join(", ");

  function addLine() {
    if (!stocked.length) return toast.warning(t("send.noStock", { item: t("col.item") }));
    setLines((ls) => [...ls, { itemId: "", batchId: "", vials: 0 }]);
  }
  function changeItem(i: number, itemId: string) {
    if (!fefoLot(sourceId, itemId)) return toast.warning(t("send.noStock", { item: itemById(itemId).name }));
    // an item picked by hand replaces its follow line
    setLines((ls) => follow(ls.map((x, j) => (j === i ? { itemId, batchId: "", vials: 0 } : x)).filter((x, j) => j === i || !(x.auto && x.itemId === itemId))));
  }
  function setVials(i: number, v: number) {
    setLines((ls) => follow(ls.map((x, j) => (j === i ? { ...x, vials: v, manual: x.auto ? true : x.manual } : x))));
  }
  // a follow line comes back while its vaccine is listed, so removing it means sending none
  function removeLine(i: number) {
    setLines((ls) => follow(ls[i]?.auto ? ls.map((x, j) => (j === i ? { ...x, vials: 0, manual: true } : x)) : ls.filter((_, j) => j !== i)));
  }
  function resetFollow(i: number) {
    setLines((ls) => follow(ls.map((x, j) => (j === i ? { ...x, manual: false } : x))));
  }
  const reset = () => setLines([]);
  const filledLines = lines.filter((l) => l.vials > 0);
  const totalVials = filledLines.reduce((s, l) => s + l.vials, 0);
  const totalDoses = filledLines.reduce((s, l) => s + l.vials * itemById(l.itemId).packSize, 0);
  // the same lot on two lines draws on one balance: check the sum per lot
  const perLot = new Map<string, number>();
  filledLines.forEach((l) => l.batchId && perLot.set(l.batchId, (perLot.get(l.batchId) ?? 0) + l.vials));
  const lotOver = (l: SendLine) => !!l.batchId && (perLot.get(l.batchId) ?? 0) > available(l);
  const lotExpired = (l: SendLine) => !!l.batchId && daysUntil(batchById(l.batchId).expiry) < 0;
  const lineError = (l: SendLine) =>
    l.vials <= 0 ? null
    : !l.itemId ? t("val.pickItem")
    : !l.batchId ? t("val.pickLot")
    : lotExpired(l) ? t("val.lotExpired")
    : lotOver(l) ? t("val.overStock", { n: num(available(l)) })
    : null;
  const anyOver = filledLines.some(lotOver);
  const samePlace = mode === "redist" && !!fromId && fromId === toId;
  const invalid =
    !toId || (mode === "redist" && !fromId) || samePlace || !filledLines.length || anyOver ||
    filledLines.some((l) => !!lineError(l)) || (needsRequest && !requestId);

  async function submit() {
    setBusy(true);
    let error: Parameters<typeof errText>[1];
    try {
      ({ error } = await supabaseBrowser().rpc("rpc_dispatch", {
        p_to: locDb(toId),
        p_lines: filledLines.map((l) => ({ batch_id: Number(l.batchId), vials: l.vials })),
        p_request: mode === "normal" && requestId ? Number(requestId) : null,
        p_from: mode === "redist" ? locDb(fromId) : null,
      }));
    } catch (e) {
      setBusy(false);
      return toast.error(thrownText(t, e));
    }
    setBusy(false);
    if (error) return toast.error(errText(t, error));
    toast.success(t("send.done", { place: locById(toId).name }));
    reset();
    setRequestId("");
    onDone?.();
    await reload();
  }

  return (
    <div>
      <FormFields>
        {can("transfer.redistribute") && (
          <div className="sm:col-span-2 lg:col-span-3">
            <ToggleGroup type="single" variant="outline" value={mode} onValueChange={(v) => { if (v) { setMode(v as typeof mode); reset(); } }} className="w-full sm:w-auto">
              <ToggleGroupItem value="normal" className="gap-1.5 px-3"><Send className="size-4" /> {t("send.modeNormal")}</ToggleGroupItem>
              <ToggleGroupItem value="redist" className="gap-1.5 px-3"><ArrowRightLeft className="size-4" /> {t("send.modeRedist")}</ToggleGroupItem>
            </ToggleGroup>
          </div>
        )}
        <Field label={t("send.from")} error={samePlace ? t("send.samePlace") : undefined}>
          {mode === "redist" ? (
            <Select value={fromId} onValueChange={(v) => { setFromId(v); reset(); }}>
              <SelectTrigger className="w-full min-w-0" aria-label={t("send.from")}><SelectValue placeholder={t("admin.pickPlace")} /></SelectTrigger>
              <SelectContent>{targets.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
            </Select>
          ) : (
            <ReadOnlyBox>{location.name}</ReadOnlyBox>
          )}
        </Field>
        <Field
          label={t("send.to")}
          hint={mode === "normal" ? t("send.toHint") : undefined}
          error={!toId && filledLines.length > 0 ? t("val.pickPlace") : undefined}
        >
          <Select value={toId} onValueChange={(v) => { setToId(v); setRequestId(""); }}>
            <SelectTrigger className="w-full min-w-0" aria-label={t("send.to")} aria-invalid={(!toId && filledLines.length > 0) || undefined}><SelectValue placeholder={t("admin.pickPlace")} /></SelectTrigger>
            <SelectContent>{targets.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        {mode === "normal" && (
          <Field
            label={needsRequest ? t("send.request") : t("send.requestOptional")}
            error={needsRequest && !requestId && filledLines.length > 0 ? t("send.requestRequired") : undefined}
          >
            <Select value={requestId || "none"} onValueChange={(v) => setRequestId(v === "none" ? "" : v)}>
              <SelectTrigger className="w-full min-w-0" aria-label={t("send.request")} aria-invalid={(needsRequest && !requestId && filledLines.length > 0) || undefined}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{needsRequest ? t("send.pickRequest") : t("send.noRequest")}</SelectItem>
                {approvedReqs.map((r) => <SelectItem key={r.id} value={r.id}>{r.ref}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
        )}
      </FormFields>

      <LinesHead
        cols={LINE_COLS}
        labels={[{ text: t("col.item") }, { text: t("col.lot") }, { text: t("stock.available"), end: true }, { text: t("col.vials"), end: true }, { text: t("col.doses"), end: true }, { text: "" }]}
      />
      {lines.length === 0 ? (
        <EmptyState icon={Send} title={t("send.emptyTitle")} description={t("send.emptySub")} action={<Button variant="outline" onClick={addLine}><Plus /> {t("action.addLine")}</Button>} />
      ) : (
        <ul className="divide-y">
          {lines.map((l, i) => {
            const av = available(l);
            return (
              <LineRow key={`${l.itemId}-${i}`} cols={LINE_COLS}>
                <Cell label={t("col.item")} wide>
                  {l.auto ? (
                    <FollowLabel name={itemById(l.itemId).name} from={followFrom(l.itemId)} changed={!!l.manual} onReset={() => resetFollow(i)} />
                  ) : (
                    <Select value={l.itemId} onValueChange={(v) => changeItem(i, v)}>
                      <SelectTrigger className="w-full min-w-0" aria-label={t("col.item")}><SelectValue placeholder={t("pick.item")} /></SelectTrigger>
                      <SelectContent>{stocked.map((it) => <SelectItem key={it.id} value={it.id}>{it.name}</SelectItem>)}</SelectContent>
                    </Select>
                  )}
                </Cell>
                <Cell label={t("col.lot")} wide>
                  <Select value={l.batchId} onValueChange={(v) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, batchId: v } : x)))} disabled={!l.itemId}>
                    <SelectTrigger className="w-full min-w-0 font-mono text-xs" aria-label={t("col.lot")}><SelectValue placeholder={t("pick.lot")} /></SelectTrigger>
                    <SelectContent>
                      {lotOptions(l.itemId).map((o) => (
                        // an expired lot is wasted, never sent (the database refuses it too)
                        <SelectItem key={o.batchId} value={o.batchId} disabled={daysUntil(o.expiry) < 0} className="font-mono text-xs">
                          {o.lot} · {date(o.expiry)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Cell>
                <Cell label={t("stock.available")} end>
                  <span className="text-sm tabular text-muted-foreground">{num(av)}</span>
                </Cell>
                <Cell label={t("col.vials")}>
                  <NumInput value={l.vials} max={lotOver(l) ? 0 : undefined} label={`${itemById(l.itemId).name} ${t("col.vials")}`} onChange={(v) => setVials(i, v)} />
                </Cell>
                <Cell label={t("col.doses")} end>
                  <span className={cn("text-sm tabular", lotOver(l) ? "text-destructive" : "text-muted-foreground")}>{num(l.vials * itemById(l.itemId).packSize)}</span>
                </Cell>
                <RemoveLine onClick={() => removeLine(i)} />
                {lineError(l) && <FieldError className="col-span-2 md:col-span-6 md:text-right">{lineError(l)}</FieldError>}
              </LineRow>
            );
          })}
        </ul>
      )}

      <FormFooter
        left={lines.length > 0 && <Button variant="outline" onClick={addLine}><Plus /> {t("action.addLine")}</Button>}
        stats={<>
          <FooterStat label={t("col.lines")} value={filledLines.length} />
          <FooterStat label={t("col.vials")} value={num(totalVials)} danger={anyOver} />
          <FooterStat label={t("col.doses")} value={num(totalDoses)} />
        </>}
        note={t(mode === "normal" ? "send.note" : "send.noteRedist")}
      >
        <Button disabled={invalid || busy} onClick={submit}>
          {busy && <Loader2 className="animate-spin" />}
          {t(mode === "normal" ? "send.dispatch" : "send.dispatchRedist")}
        </Button>
      </FormFooter>
    </div>
  );
}

/* ---------------- Monthly distribution (Region) ---------------- */
/** its own page in the sidebar (/distribution): a list of distributions, each made and changed in a pop-up form */
export function DistributionScreen() {
  const { location } = useSession();
  const { t } = useT();
  if (!location) return null;
  return (
    <div>
      <PageHeader title={t("dist.title")} description={t("dist.sub")} />
      <DistributionList />
    </div>
  );
}

const DIST_PLANS = "epi.dist.plans";
const OLD_DIST_DRAFT = "epi.dist.draft";
type Row = Record<string, number>;
type Grid = Record<string, Row>;
/** base: the vials every ticked place gets; grid / fixed: a place's own amounts, only for places that were changed */
type DistDraft = { base: Row; baseFix: Row; chosen: string[]; grid: Grid; fixed: Grid };
/** one distribution, kept on this device: a draft until it is sent, then a record that can be used again */
type DistPlan = DistDraft & { id: string; name: string; status: "draft" | "sent"; at: string };

const blankDraft = (): DistDraft => ({ base: {}, baseFix: {}, chosen: [], grid: {}, fixed: {} });
const asDraft = (d: Partial<DistDraft> | undefined): DistDraft => ({
  base: d?.base ?? {},
  baseFix: d?.baseFix ?? {},
  chosen: d?.chosen ?? Object.keys(d?.grid ?? {}),
  grid: d?.grid ?? {},
  fixed: d?.fixed ?? {},
});
function loadPlans(): DistPlan[] {
  try {
    const list: DistPlan[] = JSON.parse(readStored(DIST_PLANS) ?? "[]").map((p: DistPlan) => ({ ...p, ...asDraft(p) }));
    // the single draft the page kept before distributions had a list
    const old = readStored(OLD_DIST_DRAFT);
    if (old) {
      list.unshift({ ...asDraft(JSON.parse(old)), id: crypto.randomUUID(), name: "", status: "draft", at: new Date().toISOString() });
      writeStored(DIST_PLANS, JSON.stringify(list));
      writeStored(OLD_DIST_DRAFT, null);
    }
    return list;
  } catch {
    return [];
  }
}

const withValue = (row: Row, i: string, v: number | undefined) => {
  const r = { ...row };
  if (v === undefined) delete r[i];
  else r[i] = v;
  return r;
};
const withoutPlace = (g: Grid, p: string) => Object.fromEntries(Object.entries(g).filter(([id]) => id !== p));
const isVaccine = (i: string) => antigens.some((a) => a.id === i);
// what follows the vaccines (diluents and admin supply rules)
const distFollowers = () => [...followTotals(antigens.map((a) => ({ antigenId: a.id, vials: 1 }))).keys()].map(itemById);
const distColumns = () => [...antigens, ...distFollowers()];
const suggestFor = (row: Row) => followTotals(antigens.map((a) => ({ antigenId: a.id, vials: row[a.id] ?? 0 })));
/** the vials of one item a place gets: its own amounts if it has them, else the shared ones; diluents follow unless typed over */
function planValue(d: DistDraft, p: string, i: string) {
  const row = d.grid[p] ?? d.base;
  if (isVaccine(i)) return row[i] ?? 0;
  return (d.grid[p] !== undefined ? d.fixed[p]?.[i] : d.baseFix[i]) ?? suggestFor(row).get(i)?.packs ?? 0;
}
const planVials = (d: DistDraft, p: string) => antigens.reduce((s, a) => s + planValue(d, p, a.id), 0);
const planTotal = (d: DistDraft) => d.chosen.reduce((s, p) => s + planVials(d, p), 0);
const planItems = (d: DistDraft) => distColumns().filter((c) => d.chosen.some((p) => planValue(d, p, c.id) > 0)).map((c) => c.name).join(", ");
const planPlaces = (d: DistDraft) => d.chosen.map((p) => locById(p).name).join(", ");

/** the distributions as a table, the same way Receive lists what came in; New / Edit / Use again open the form */
function DistributionList() {
  const { t } = useT();
  const [plans, setPlans] = useState<DistPlan[]>(loadPlans);
  const [editing, setEditing] = useState<DistPlan | null>(null);
  const [deleting, setDeleting] = useState<DistPlan | null>(null);
  const [q, setQ] = useState("");
  const { filters, setFilters, pass } = useFilters();
  const store = (next: DistPlan[]) => {
    setPlans(next);
    writeStored(DIST_PLANS, next.length ? JSON.stringify(next) : null);
  };
  /** puts the given plans first, replacing any with the same id */
  const upsert = (...ps: DistPlan[]) => store([...ps, ...plans.filter((x) => !ps.some((p) => p.id === x.id))]);
  const fresh = (d: DistDraft, name: string): DistPlan => ({ ...d, id: crypto.randomUUID(), name, status: "draft", at: new Date().toISOString() });
  const nameOf = (p: DistPlan) => p.name || t("dist.defaultName", { date: date(p.at.slice(0, 10)) });

  const all = [...plans].sort((a, b) => (a.status === b.status ? b.at.localeCompare(a.at) : a.status === "draft" ? -1 : 1));
  const needle = q.trim().toLowerCase();
  const list = all.filter((p) => (!needle || [nameOf(p), planPlaces(p), planItems(p)].some((s) => s.toLowerCase().includes(needle))) && pass("status", p.status));
  const groups: FilterGroup[] = [{ id: "status", label: t("filter.status"), options: optionsOf(all, (p) => p.status, (v) => t(`dist.s.${v}`), ["draft", "sent"]) }];

  return (
    <>
      <Card className="gap-0 py-0">
        <Toolbar
          q={q}
          setQ={setQ}
          placeholder={t("dist.search")}
          filters={<FilterMenu groups={groups} value={filters} onChange={setFilters} />}
          action={<Button onClick={() => setEditing(fresh(blankDraft(), ""))}><Plus /> {t("dist.new")}</Button>}
        />
        {all.length === 0 ? (
          <EmptyState icon={Send} title={t("dist.empty")} description={t("dist.sub")} />
        ) : list.length === 0 ? (
          <EmptyState icon={Search} title={t("table.noMatch")} />
        ) : (
          <Paged rows={list}>{(page) => (
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>{t("dist.name")}</TableHead>
                  <TableHead>{t("dist.step2")}</TableHead>
                  <TableHead>{t("col.items")}</TableHead>
                  <TableHead className="text-right">{t("col.vials")}</TableHead>
                  <TableHead>{t("col.status")}</TableHead>
                  <TableHead>{t("dist.when")}</TableHead>
                  <ActionsHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell className="font-medium whitespace-nowrap">{nameOf(p)}</TableCell>
                    <TableCell className="max-w-56 truncate text-sm" title={planPlaces(p)}>
                      {p.chosen.length ? <>{t("dist.placesN", { n: p.chosen.length })} <span className="text-muted-foreground">· {planPlaces(p)}</span></> : "—"}
                    </TableCell>
                    <TableCell className="max-w-56 truncate text-sm" title={planItems(p)}>{planItems(p) || "—"}</TableCell>
                    <TableCell className="text-right tabular">{num(planTotal(p))}</TableCell>
                    <TableCell><StatusBadge tone={p.status === "sent" ? "success" : "warning"}>{t(`dist.s.${p.status}`)}</StatusBadge></TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">{dateTime(p.at)}</TableCell>
                    <TableCell>
                      <RowActions>
                        {p.status === "draft" ? (
                          <RowAction label={t("action.edit")} onClick={() => setEditing(p)}><Pencil /></RowAction>
                        ) : (
                          <RowAction label={t("dist.again")} onClick={() => setEditing(fresh(p, p.name))}><Copy /></RowAction>
                        )}
                        <RowAction label={t("action.delete")} danger onClick={() => setDeleting(p)}><Trash2 /></RowAction>
                      </RowActions>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}</Paged>
        )}
      </Card>

      {editing && (
        <FormDialog open onClose={() => setEditing(null)} title={plans.some((p) => p.id === editing.id) ? t("dist.edit") : t("dist.new")} description={t("dist.newSub")}>
          <DistributionForm
            key={editing.id}
            plan={editing}
            onSave={(p) => {
              upsert(p);
              toast.success(t("dist.saved"));
              setEditing(null);
            }}
            onCancel={() => setEditing(null)}
            onSent={(ps) => {
              upsert(...ps);
              // a place that failed stays in a draft that is still open, so it can be fixed and sent again
              const left = ps.find((p) => p.status === "draft");
              setEditing(left ?? null);
            }}
          />
        </FormDialog>
      )}

      <Dialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{deleting && t("dist.deleteTitle", { name: nameOf(deleting) })}</DialogTitle>
            <DialogDescription>{t("dist.deleteBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>{t("action.cancel")}</Button>
            <Button
              variant="destructive"
              onClick={() => {
                store(plans.filter((p) => p.id !== deleting?.id));
                setDeleting(null);
              }}
            >
              {t("action.delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** the pop-up form of one distribution: a name, the vials once, the places; Save draft keeps it, Send makes one transfer per place */
function DistributionForm({ plan, onSave, onSent, onCancel }: { plan: DistPlan; onSave: (p: DistPlan) => void; onSent: (ps: DistPlan[]) => void; onCancel: () => void }) {
  const { t } = useT();
  const { reload } = useSession();
  const places = childrenOf(regionId()).filter((l) => l.active);
  const [name, setName] = useState(plan.name);
  const [base, setBase] = useState<Row>(plan.base);
  // diluent and supply numbers typed over the suggested ones, for the shared amounts
  const [baseFix, setBaseFix] = useState<Row>(plan.baseFix);
  const [chosen, setChosen] = useState<string[]>(plan.chosen.filter((id) => places.some((p) => p.id === id)));
  const [grid, setGrid] = useState<Grid>(plan.grid);
  const [fixed, setFixed] = useState<Grid>(plan.fixed);
  // the place whose own amounts are open for editing
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);

  const cur: DistDraft = { base, baseFix, chosen, grid, fixed };
  const followers = distFollowers();
  const columns = [...antigens, ...followers];
  const own = (p: string) => grid[p] !== undefined;
  const value = (p: string, i: string) => planValue(cur, p, i);
  const baseValue = (i: string) => (isVaccine(i) ? (base[i] ?? 0) : (baseFix[i] ?? suggestFor(base).get(i)?.packs ?? 0));
  const ticked = places.filter((p) => chosen.includes(p.id));
  const rowTotal = (p: string) => planVials(cur, p);
  const colTotal = (i: string) => ticked.reduce((s, p) => s + value(p.id, i), 0);
  // what can go out: whole vials of lots still in date, counted per lot the way send takes them
  const regionVials = (i: string) => lotsOf(regionId()).filter((l) => l.itemId === i && daysUntil(l.expiry) > 0).reduce((s, l) => s + packsOf(i, l.doses), 0);
  const sending = ticked.filter((p) => rowTotal(p.id) > 0);
  const totalVials = sending.reduce((s, p) => s + rowTotal(p.id), 0);
  const over = columns.some((c) => colTotal(c.id) > regionVials(c.id));
  const shown = places.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const asPlan = (d: DistDraft, extra?: Partial<DistPlan>): DistPlan => ({ ...plan, ...d, name: name.trim(), at: new Date().toISOString(), ...extra });

  const setBaseValue = (i: string, v: number | undefined) => (isVaccine(i) ? setBase((b) => withValue(b, i, v)) : setBaseFix((b) => withValue(b, i, v)));
  const setOwnValue = (p: string, i: string, v: number) =>
    isVaccine(i) ? setGrid((g) => ({ ...g, [p]: withValue(g[p] ?? {}, i, v) })) : setFixed((g) => ({ ...g, [p]: withValue(g[p] ?? {}, i, v) }));
  const resetPlace = (p: string) => {
    setGrid((g) => withoutPlace(g, p));
    setFixed((g) => withoutPlace(g, p));
    setOpen((o) => (o === p ? null : o));
  };
  const makeOwn = (p: string) => {
    setGrid((g) => ({ ...g, [p]: Object.fromEntries(antigens.map((a) => [a.id, base[a.id] ?? 0])) }));
    setFixed((g) => ({ ...g, [p]: { ...baseFix } }));
    setOpen(p);
  };
  const toggle = (p: string, on: boolean) => {
    setChosen((c) => (on ? [...c, p] : c.filter((x) => x !== p)));
    if (!on) resetPlace(p);
  };

  // one transfer per place, all sharing a batch_ref; lots split first-expiry-first; diluent follows its antigen
  async function send() {
    setBusy(true);
    const left = new Map(lotsOf(regionId()).filter((l) => daysUntil(l.expiry) > 0).map((l) => [l.batchId, packsOf(l.itemId, l.doses)]));
    const take = (itemId: string, vials: number) => {
      const out: { batch_id: number; vials: number }[] = [];
      for (const l of lotsOf(regionId()).filter((x) => x.itemId === itemId && left.has(x.batchId))) {
        if (vials <= 0) break;
        const n = Math.min(vials, left.get(l.batchId)!);
        if (n > 0) {
          out.push({ batch_id: Number(l.batchId), vials: n });
          left.set(l.batchId, left.get(l.batchId)! - n);
          vials -= n;
        }
      }
      return out;
    };
    const batchRef = crypto.randomUUID();
    const failed: string[] = [];
    const sent: string[] = [];
    for (const p of sending) {
      const before = new Map(left);
      let short: string | null = null;
      const lines = columns.flatMap((it) => {
        const v = value(p.id, it.id);
        if (v <= 0) return [];
        const got = take(it.id, v);
        if (got.reduce((n, x) => n + x.vials, 0) < v) short ??= it.name;
        return got;
      });
      // a place gets its whole list or nothing, never a silent part of it
      if (short) {
        before.forEach((v, k) => left.set(k, v));
        failed.push(t("val.distShort", { item: short, place: p.name }));
        continue;
      }
      if (!lines.length) continue;
      try {
        const { error } = await supabaseBrowser().rpc("rpc_dispatch", { p_to: locDb(p.id), p_lines: lines, p_batch_ref: batchRef });
        if (error) failed.push(`${p.name}: ${errText(t, error)}`);
        else sent.push(p.id);
      } catch (e) {
        failed.push(`${p.name}: ${thrownText(t, e)}`);
      }
      if (!sent.includes(p.id)) before.forEach((v, k) => left.set(k, v));
    }
    setBusy(false);
    if (sent.length) toast.success(t("dist.done", { n: sent.length }));
    if (failed.length) toast.error(failed.join("\n"), { duration: 15000 });
    const only = (ids: string[]): DistDraft => {
      const pick = (g: Grid) => Object.fromEntries(Object.entries(g).filter(([id]) => ids.includes(id)));
      return { base, baseFix, chosen: ids, grid: pick(grid), fixed: pick(fixed) };
    };
    const rest = chosen.filter((id) => !sent.includes(id));
    if (!sent.length) {
      // nothing went out: keep it as a draft
      onSent([asPlan(cur)]);
    } else if (!failed.length) {
      // everything that had vials went out: this distribution is now a sent record
      onSent([asPlan(only(sent), { status: "sent" })]);
    } else {
      // part went out: a sent record for those places, and this draft keeps the rest
      onSent([asPlan(only(sent), { id: crypto.randomUUID(), status: "sent" }), asPlan(only(rest))]);
    }
    await reload();
  }

  /** one shared amount, with the total for every ticked place and what the store has left */
  const baseField = (it: { id: string; name: string }, follower: boolean) => {
    const have = regionVials(it.id);
    const tot = colTotal(it.id);
    const changed = follower && baseFix[it.id] !== undefined;
    const from = follower ? (suggestFor(base).get(it.id)?.from ?? []).map((x) => itemById(x).name).join(", ") : "";
    return (
      <Field
        key={it.id}
        label={it.name}
        htmlFor={`dist-${it.id}`}
        hint={ticked.length ? t("dist.leftAll", { total: num(tot), left: num(Math.max(have - tot, 0)), have: num(have) }) : t("dist.inStore", { have: num(have) })}
        error={tot > have ? t("dist.overStore", { have: num(have) }) : undefined}
      >
        <NumInput id={`dist-${it.id}`} value={baseValue(it.id)} max={tot > have ? 0 : undefined} label={it.name} onChange={(n) => setBaseValue(it.id, n)} />
        {follower && (
          <p className="text-xs text-muted-foreground">
            {t("follow.with", { items: from || "—" })}
            {changed && (
              <>
                {" · "}
                <button type="button" className="text-brand hover:underline" onClick={() => setBaseValue(it.id, undefined)}>
                  {t("follow.reset")}
                </button>
              </>
            )}
          </p>
        )}
      </Field>
    );
  };

  return (
    <div>
      <FormFields>
        <Field label={t("dist.name")} htmlFor="dist-name">
          <Input id="dist-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={t("dist.defaultName", { date: date(TODAY) })} className="h-9" />
        </Field>
        <Field label={t("send.from")}>
          <ReadOnlyBox>{locById(regionId()).name}</ReadOnlyBox>
        </Field>
      </FormFields>

      <section className="grid gap-4 border-b p-4 sm:p-6">
        <div>
          <h3 className="text-sm font-semibold">{t("dist.step1")}</h3>
          <p className="text-xs text-muted-foreground">{t("dist.step1Sub")}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{antigens.map((a) => baseField(a, false))}</div>
        {followers.length > 0 && (
          <>
            <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t("dist.followers")}</h4>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{followers.map((f) => baseField(f, true))}</div>
          </>
        )}
      </section>

      <section className="grid gap-3 pt-4 sm:pt-6">
        <div className="flex flex-wrap items-center gap-2 px-4 sm:px-6">
          <h3 className="mr-auto text-sm font-semibold">
            {t("dist.step2")} <span className="font-normal text-muted-foreground tabular">· {t("dist.chosen", { n: ticked.length })}</span>
          </h3>
          <div className="relative w-full sm:w-60">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("admin.searchPlaces")} aria-label={t("admin.searchPlaces")} className="h-9 pl-8" />
          </div>
          <Button variant="outline" disabled={shown.every((p) => chosen.includes(p.id))} onClick={() => setChosen((c) => [...new Set([...c, ...shown.map((p) => p.id)])])}>
            {t("dist.selectAll")}
          </Button>
          <Button
            variant="ghost"
            disabled={!chosen.length}
            onClick={() => {
              setChosen([]);
              setGrid({});
              setFixed({});
              setOpen(null);
            }}
          >
            {t("dist.clear")}
          </Button>
        </div>
        {shown.length === 0 ? (
          <EmptyState title={t("table.noMatch")} />
        ) : (
          <ul className="divide-y border-t">
            {shown.map((p) => {
              const on = chosen.includes(p.id);
              const summary = columns.filter((c) => value(p.id, c.id) > 0).map((c) => `${c.name} ${num(value(p.id, c.id))}`).join(" · ");
              return (
                <li key={p.id} className={cn("px-4 py-3 sm:px-6", on && "bg-muted/30")}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <Checkbox id={`dist-p-${p.id}`} checked={on} onCheckedChange={(v) => toggle(p.id, v === true)} />
                    <label htmlFor={`dist-p-${p.id}`} className="min-w-0 flex-1 cursor-pointer">
                      <span className="block truncate font-medium">{p.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">{on ? summary || t("dist.nothing") : p.ownership ? placeKind(t, p) : ""}</span>
                    </label>
                    {on && (
                      <div className="flex items-center gap-2">
                        {own(p.id) && <Badge variant="secondary">{t("dist.own")}</Badge>}
                        <span className="text-sm font-medium whitespace-nowrap tabular">{t("word.vials", { n: num(rowTotal(p.id)) })}</span>
                        {own(p.id) ? (
                          <>
                            <Button variant="ghost" size="sm" onClick={() => setOpen(open === p.id ? null : p.id)}>
                              {open === p.id ? t("dist.hide") : t("action.edit")}
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => resetPlace(p.id)}>
                              {t("dist.useSame")}
                            </Button>
                          </>
                        ) : (
                          <Button variant="ghost" size="sm" onClick={() => makeOwn(p.id)}>
                            {t("dist.change")}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                  {on && own(p.id) && open === p.id && (
                    <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:pl-7 lg:grid-cols-5">
                      {columns.map((c) => (
                        <div key={c.id} className="grid gap-1">
                          <Label htmlFor={`dist-${p.id}-${c.id}`} className="text-xs text-muted-foreground">{c.name}</Label>
                          <NumInput id={`dist-${p.id}-${c.id}`} value={value(p.id, c.id)} label={`${p.name} ${c.name}`} onChange={(n) => setOwnValue(p.id, c.id, n)} />
                        </div>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <FormFooter
        left={<Button variant="outline" disabled={busy} onClick={() => onSave(asPlan(cur, { status: "draft" }))}>{t("dist.saveDraft")}</Button>}
        stats={<>
          <FooterStat label={t("dist.filled")} value={`${sending.length}`} />
          <FooterStat label={t("col.vials")} value={num(totalVials)} danger={over} />
        </>}
        note={t("dist.note")}
      >
        <Button variant="ghost" disabled={busy} onClick={onCancel}>{t("action.cancel")}</Button>
        <Button disabled={!sending.length || over || busy} onClick={send}>
          {busy && <Loader2 className="animate-spin" />}
          {t("dist.dispatch", { n: sending.length })}
        </Button>
      </FormFooter>
    </div>
  );
}

/* ---------------- Receive (Region) ---------------- */
type RcvLine = { itemId: string; lot: string; expiry: string; vials: number };
const blankRcv = (): RcvLine => ({ itemId: "", lot: "", expiry: "", vials: 0 });

function Receive({ onDone }: { onDone?: () => void }) {
  const { t } = useT();
  const { reload } = useSession();
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState("");
  const [lines, setLines] = useState<RcvLine[]>([blankRcv()]);
  const started = lines.some((l) => l.itemId || l.lot || l.expiry || l.vials > 0);
  // what is wrong with one line, shown under it once anything on it is filled in
  const lineError = (l: RcvLine, i: number) => {
    if (!(l.itemId || l.lot || l.expiry || l.vials > 0)) return lines.length > 1 && started ? t("val.pickItem") : null;
    const lot = l.lot.trim();
    if (!l.itemId) return t("val.pickItem");
    if (!lot) return t("err.LOT_REQUIRED");
    if (!l.expiry) return t("err.EXPIRY_REQUIRED");
    if (daysUntil(l.expiry) <= 0) return t("val.expiryPast");
    if (l.vials <= 0) return t("val.qtyPositive");
    // a lot already on record keeps its expiry; two lines of the same lot must agree
    const known = batches.find((b) => b.itemId === l.itemId && b.lot === lot);
    if (known && known.expiry !== l.expiry) return t("err.LOT_EXPIRY_MISMATCH");
    if (lines.some((o, j) => j !== i && o.itemId === l.itemId && o.lot.trim() === lot && o.expiry && o.expiry !== l.expiry)) return t("val.dupLot");
    return null;
  };
  const valid = !!source && lines.every((l, i) => !lineError(l, i)) && lines.some((l) => l.vials > 0);
  const upd = (i: number, patch: Partial<RcvLine>) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const totalVials = lines.reduce((s, l) => s + l.vials, 0);
  const totalDoses = lines.reduce((s, l) => s + l.vials * itemById(l.itemId).packSize, 0);

  async function submit() {
    setBusy(true);
    let error: Parameters<typeof errText>[1];
    try {
      ({ error } = await supabaseBrowser().rpc("rpc_receive", {
        p_lines: lines.map((l) => ({ item_id: itemDb(l.itemId), lot: l.lot.trim(), expiry: l.expiry, vials: l.vials })),
        p_source: source === "other" ? t("rcv.other") : source,
      }));
    } catch (e) {
      setBusy(false);
      return toast.error(thrownText(t, e));
    }
    setBusy(false);
    if (error) return toast.error(errText(t, error));
    toast.success(t("rcv.done", { n: lines.length }));
    setLines([blankRcv()]);
    onDone?.();
    await reload();
  }

  return (
    <div>
      <FormFields>
        <Field label={t("rcv.source")} error={started && !source ? t("val.pickSource") : undefined}>
          <Select value={source} onValueChange={setSource}>
            <SelectTrigger className="w-full min-w-0" aria-label={t("rcv.source")} aria-invalid={(started && !source) || undefined}><SelectValue placeholder={t("pick.source")} /></SelectTrigger>
            <SelectContent>
              {["UNICEF", "Federal MoH", "WHO"].map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
              <SelectItem value="other">{t("rcv.other")}</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label={t("rcv.date")} hint={t("rcv.dateHint")}>
          <ReadOnlyBox><span className="tabular-nums">{date(TODAY)}</span></ReadOnlyBox>
        </Field>
      </FormFields>

      <LinesHead
        cols={LINE_COLS}
        labels={[{ text: t("col.item") }, { text: t("col.lot") }, { text: t("col.expiry") }, { text: t("col.vials"), end: true }, { text: t("col.doses"), end: true }, { text: "" }]}
      />
      <ul className="divide-y">
        {lines.map((l, i) => (
          <LineRow key={i} cols={LINE_COLS}>
            <Cell label={t("col.item")} wide>
              <Select value={l.itemId} onValueChange={(v) => upd(i, { itemId: v })}>
                <SelectTrigger className="w-full min-w-0" aria-label={t("col.item")}><SelectValue placeholder={t("pick.item")} /></SelectTrigger>
                <SelectContent>{items.map((it) => <SelectItem key={it.id} value={it.id}>{it.name}</SelectItem>)}</SelectContent>
              </Select>
            </Cell>
            <Cell label={t("col.lot")} wide>
              <Input value={l.lot} maxLength={40} onChange={(e) => upd(i, { lot: e.target.value.toUpperCase() })} placeholder="PT2512-A" aria-label={t("col.lot")} className="h-9 font-mono text-xs" />
            </Cell>
            <Cell label={t("col.expiry")} wide>
              <Input
                type="date"
                value={l.expiry}
                onChange={(e) => upd(i, { expiry: e.target.value })}
                aria-label={t("col.expiry")}
                aria-invalid={(!!l.expiry && daysUntil(l.expiry) <= 0) || undefined}
                className="h-9"
              />
            </Cell>
            <Cell label={t("col.vials")}>
              <NumInput value={l.vials} label={`${itemById(l.itemId).name} ${t("col.vials")}`} onChange={(v) => upd(i, { vials: v })} />
            </Cell>
            <Cell label={t("col.doses")} end>
              <span className="text-sm tabular text-muted-foreground">{num(l.vials * itemById(l.itemId).packSize)}</span>
            </Cell>
            <RemoveLine disabled={lines.length < 2} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} />
            {started && lineError(l, i) && <FieldError className="col-span-2 md:col-span-6 md:text-right">{lineError(l, i)}</FieldError>}
          </LineRow>
        ))}
      </ul>

      <FormFooter
        left={<Button variant="outline" onClick={() => setLines((ls) => [...ls, blankRcv()])}><Plus /> {t("action.addLine")}</Button>}
        stats={<>
          <FooterStat label={t("col.lines")} value={lines.filter((l) => l.vials > 0).length} />
          <FooterStat label={t("col.vials")} value={num(totalVials)} />
          <FooterStat label={t("col.doses")} value={num(totalDoses)} />
        </>}
        note={started && !valid ? t("val.fixLines") : t("rcv.sub")}
      >
        <Button disabled={!valid || busy} onClick={submit}>
          {busy && <Loader2 className="animate-spin" />}
          {t("rcv.submit")}
        </Button>
      </FormFooter>
    </div>
  );
}

/* ---------------- History tables ---------------- */
const trTone: Record<Transfer["status"], Tone> = { DISPATCHED: "warning", RECEIVED: "success", RECEIVED_WITH_DISCREPANCY: "danger" };
const vialsOf = (lines: { vials: number }[]) => lines.reduce((s, l) => s + l.vials, 0);
const itemNames = (lines: { itemId: string }[]) => [...new Set(lines.map((l) => itemById(l.itemId).name))].join(", ");

/** A pop-up form, the same way every "New ..." button in the app opens its form */
function FormDialog({ open, onClose, title, description, children }: { open: boolean; onClose: () => void; title: string; description?: string; children: ReactNode }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] gap-0 overflow-y-auto bg-card p-0 sm:max-w-5xl">
        <DialogHeader className="border-b p-4 pr-12 sm:px-6">
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

/** search box + filters + the "New ..." button, above every history table */
function Toolbar({ q, setQ, placeholder, filters, action }: { q: string; setQ: (v: string) => void; placeholder: string; filters: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b p-3 sm:px-4">
      <div className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} aria-label={placeholder} className="pl-8" />
      </div>
      {filters}
      {action && <div className="ml-auto">{action}</div>}
    </div>
  );
}

/** transfers as a searchable, filterable, paged table; used by Incoming, Send and History */
function TransferTable({ all, emptyTitle, action, dateCol = "sent" }: { all: Transfer[]; emptyTitle: string; action?: ReactNode; dateCol?: "sent" | "received" }) {
  const { t } = useT();
  const { can } = useSession();
  const manage = can("transaction.edit");
  const [editing, setEditing] = useState<Transfer | null>(null);
  const [deleting, setDeleting] = useState<Transfer | null>(null);
  const [q, setQ] = useState("");
  const { filters, setFilters, pass } = useFilters();
  const dateOf = (tr: Transfer) => (dateCol === "received" ? (tr.receivedAt ?? tr.dispatchedAt) : tr.dispatchedAt);
  const sorted = [...all].sort((a, b) => dateOf(b).localeCompare(dateOf(a)));
  const needle = q.trim().toLowerCase();
  const list = sorted.filter(
    (tr) =>
      (!needle || [tr.ref, locById(tr.fromId).name, locById(tr.toId).name, itemNames(tr.lines)].some((s) => s.toLowerCase().includes(needle))) &&
      pass("status", tr.status) &&
      pass("kind", tr.kind) &&
      pass("place", [tr.fromId, tr.toId]) &&
      pass("item", tr.lines.map((l) => l.itemId)),
  );
  const places = [...new Set(all.flatMap((tr) => [tr.fromId, tr.toId]))];
  const itemIds = [...new Set(all.flatMap((tr) => tr.lines.map((l) => l.itemId)))];
  const groups: FilterGroup[] = [
    { id: "status", label: t("filter.status"), options: optionsOf(all, (tr) => tr.status, (v) => t(`status.${v}`), ["DISPATCHED", "RECEIVED", "RECEIVED_WITH_DISCREPANCY"]) },
    { id: "kind", label: t("hist.kind"), options: optionsOf(all, (tr) => tr.kind, (v) => (v === "REDISTRIBUTION" ? t("tr.redistribution") : t("hist.kTransfer")), ["TRANSFER", "REDISTRIBUTION"]) },
    {
      id: "place",
      label: t("filter.place"),
      options: places
        .map((id) => ({ value: id, label: locById(id).name, n: all.filter((tr) => tr.fromId === id || tr.toId === id).length }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    },
    {
      id: "item",
      label: t("filter.item"),
      options: itemIds
        .map((id) => ({ value: id, label: itemById(id).name, n: all.filter((tr) => tr.lines.some((l) => l.itemId === id)).length }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    },
  ];
  return (
    <Card className="gap-0 py-0">
      <Toolbar q={q} setQ={setQ} placeholder={t("hist.search")} filters={<FilterMenu groups={groups} value={filters} onChange={setFilters} />} action={action} />
      {all.length === 0 ? (
        <EmptyState icon={Send} title={emptyTitle} />
      ) : list.length === 0 ? (
        <EmptyState icon={Search} title={t("table.noMatch")} />
      ) : (
      <Paged rows={list}>{(page) => (
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>{t("col.ref")}</TableHead>
            <TableHead>{t("col.route")}</TableHead>
            <TableHead>{t("col.items")}</TableHead>
            <TableHead className="text-right">{t("col.vials")}</TableHead>
            <TableHead>{dateCol === "received" ? t("col.receivedAt") : t("col.sent")}</TableHead>
            <TableHead>{t("col.status")}</TableHead>
            {manage && <ActionsHead />}
          </TableRow>
        </TableHeader>
        <TableBody>
          {page.map((tr) => (
            <TableRow key={tr.id}>
              <TableCell className="whitespace-nowrap">
                <span className="font-mono text-xs">{tr.ref}</span>
                {tr.kind === "REDISTRIBUTION" && <span className="ml-2 text-xs text-muted-foreground">{t("tr.redistribution")}</span>}
              </TableCell>
              <TableCell className="text-muted-foreground"><span className="text-foreground">{locById(tr.fromId).name}</span> → <span className="text-foreground">{locById(tr.toId).name}</span></TableCell>
              <TableCell className="max-w-64 truncate text-sm" title={itemNames(tr.lines)}>{itemNames(tr.lines)}</TableCell>
              <TableCell className="text-right tabular">{num(vialsOf(tr.lines))}</TableCell>
              <TableCell className="whitespace-nowrap text-muted-foreground">{dateTime(dateOf(tr))}</TableCell>
              <TableCell><StatusBadge tone={trTone[tr.status]}>{t(`status.${tr.status}`)}</StatusBadge></TableCell>
              {manage && (
                <TableCell>
                  <RowActions>
                    <RowAction label={t("action.edit")} onClick={() => setEditing(tr)}><Pencil /></RowAction>
                    <RowAction label={t("action.delete")} danger onClick={() => setDeleting(tr)}><Trash2 /></RowAction>
                  </RowActions>
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      )}</Paged>
      )}
      {editing && <EditTransferDialog tr={editing} onClose={() => setEditing(null)} />}
      {deleting && <DeleteDialog refText={deleting.ref} kind="txn" id={deleting.id} onClose={() => setDeleting(null)} />}
    </Card>
  );
}

function History() {
  const { scope } = useSession();
  const { t } = useT();
  return <TransferTable all={transfersInScope(scope)} emptyTitle={t("hist.empty")} />;
}

/** Incoming: deliveries on the way to accept, then everything this place has already received */
function IncomingTab({ list, onConfirm }: { list: Transfer[]; onConfirm: (id: string) => void }) {
  const { location } = useSession();
  const { t } = useT();
  if (!location) return null;
  const received = transfers.filter((tr) => tr.toId === location.id && tr.status !== "DISPATCHED");
  return (
    <div className="grid gap-6">
      <Incoming list={list} onConfirm={onConfirm} />
      <section className="grid gap-3">
        <h2 className="text-base font-semibold tracking-tight">{t("in.historyTitle")}</h2>
        <TransferTable all={received} emptyTitle={t("in.historyEmpty")} dateCol="received" />
      </section>
    </div>
  );
}

/** Send: what this place has sent (and moved between the places under it), with a pop-up form for a new one */
function SendTab() {
  const { location } = useSession();
  const { t } = useT();
  const [open, setOpen] = useState(false);
  if (!location) return null;
  const mine = new Set(childrenOf(location.id).map((c) => c.id));
  const sent = transfers.filter((tr) => tr.fromId === location.id || (tr.kind === "REDISTRIBUTION" && mine.has(tr.fromId) && mine.has(tr.toId)));
  return (
    <>
      <TransferTable all={sent} emptyTitle={t("send.historyEmpty")} action={<Button onClick={() => setOpen(true)}><Plus /> {t("send.new")}</Button>} />
      <FormDialog open={open} onClose={() => setOpen(false)} title={t("send.new")} description={t("send.newSub")}>
        <SendForm onDone={() => setOpen(false)} />
      </FormDialog>
    </>
  );
}

/** Receive: only what came into this store from outside (nothing sent out is taken off), with a pop-up form */
function ReceiveTab() {
  const { location, can } = useSession();
  const { t } = useT();
  const manage = can("transaction.edit");
  const [editing, setEditing] = useState<Receipt | null>(null);
  const [deleting, setDeleting] = useState<Receipt | null>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const { filters, setFilters, pass } = useFilters();
  if (!location) return null;
  const all = receipts.filter((r) => r.locId === location.id).sort((a, b) => b.at.localeCompare(a.at));
  const needle = q.trim().toLowerCase();
  const list = all.filter(
    (r) =>
      (!needle || [r.ref, r.source, itemNames(r.lines), ...r.lines.map((l) => batchById(l.batchId)?.lot ?? "")].some((s) => s.toLowerCase().includes(needle))) &&
      pass("source", r.source) &&
      pass("item", r.lines.map((l) => l.itemId)),
  );
  const itemIds = [...new Set(all.flatMap((r) => r.lines.map((l) => l.itemId)))];
  const groups: FilterGroup[] = [
    { id: "source", label: t("rcv.source"), options: optionsOf(all, (r) => r.source, (v) => v || "—") },
    {
      id: "item",
      label: t("filter.item"),
      options: itemIds
        .map((id) => ({ value: id, label: itemById(id).name, n: all.filter((r) => r.lines.some((l) => l.itemId === id)).length }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    },
  ];
  const dosesOf = (r: Receipt) => r.lines.reduce((s, l) => s + l.vials * itemById(l.itemId).packSize, 0);
  return (
    <>
      <Card className="gap-0 py-0">
        <Toolbar
          q={q}
          setQ={setQ}
          placeholder={t("rcv.search")}
          filters={<FilterMenu groups={groups} value={filters} onChange={setFilters} />}
          action={<Button onClick={() => setOpen(true)}><Plus /> {t("rcv.new")}</Button>}
        />
        {all.length === 0 ? (
          <EmptyState icon={PackageCheck} title={t("rcv.historyEmpty")} description={t("rcv.sub")} />
        ) : list.length === 0 ? (
          <EmptyState icon={Search} title={t("table.noMatch")} />
        ) : (
        <Paged rows={list}>{(page) => (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>{t("col.ref")}</TableHead>
              <TableHead>{t("rcv.source")}</TableHead>
              <TableHead>{t("col.items")}</TableHead>
              <TableHead className="text-right">{t("col.vials")}</TableHead>
              <TableHead className="text-right">{t("col.doses")}</TableHead>
              <TableHead>{t("col.receivedAt")}</TableHead>
              {manage && <ActionsHead />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {page.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="font-mono text-xs whitespace-nowrap">{r.ref}</TableCell>
                <TableCell>{r.source || "—"}</TableCell>
                <TableCell className="max-w-64 truncate text-sm" title={itemNames(r.lines)}>{itemNames(r.lines)}</TableCell>
                <TableCell className="text-right tabular">{num(vialsOf(r.lines))}</TableCell>
                <TableCell className="text-right tabular text-muted-foreground">{num(dosesOf(r))}</TableCell>
                <TableCell className="whitespace-nowrap text-muted-foreground">
                  {dateTime(r.at)}
                  {r.by && <span className="block text-xs">{r.by}</span>}
                </TableCell>
                {manage && (
                  <TableCell>
                    <RowActions>
                      <RowAction label={t("action.edit")} onClick={() => setEditing(r)}><Pencil /></RowAction>
                      <RowAction label={t("action.delete")} danger onClick={() => setDeleting(r)}><Trash2 /></RowAction>
                    </RowActions>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        )}</Paged>
        )}
      </Card>
      <FormDialog open={open} onClose={() => setOpen(false)} title={t("rcv.new")} description={t("rcv.sub")}>
        <Receive onDone={() => setOpen(false)} />
      </FormDialog>
      {editing && <EditReceiptDialog r={editing} onClose={() => setEditing(null)} />}
      {deleting && <DeleteDialog refText={deleting.ref} kind="txn" id={deleting.id} onClose={() => setDeleting(null)} />}
    </>
  );
}
