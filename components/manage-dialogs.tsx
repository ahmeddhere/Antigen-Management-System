"use client";
// Edit and delete for managers (administrator and region store): transfers, receipts and requests.
// The database checks the permission and scope again (rpc_transfer_edit, rpc_receive_edit,
// rpc_request_edit, rpc_txn_delete, rpc_request_delete in 20261212000017_manager_full_access.sql)
// and corrects the stock itself; these forms only collect the new values.
import { useState, type ReactNode } from "react";
import { Loader2, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { supabaseBrowser } from "@/lib/supabase/client";
import { itemDb, locDb } from "@/lib/live";
import { errText, thrownText } from "@/lib/errors";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import {
  batchById, batches, itemById, items, locById, locations, requests,
  type Receipt, type StockRequest, type Transfer,
} from "@/lib/model";
import { dateTime, num } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, StatusBadge, toCount, type Tone } from "./common";
import { ActionsHead, Paged, RowAction, RowActions } from "./data-table";

/** run one rpc: toast the answer, reload the data; true on success */
function useManageRpc() {
  const { t } = useT();
  const { reload } = useSession();
  const [busy, setBusy] = useState(false);
  async function run(name: string, args: () => Record<string, unknown>, ok: string) {
    setBusy(true);
    let error: Parameters<typeof errText>[1];
    try {
      ({ error } = await supabaseBrowser().rpc(name, args()));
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

function EditShell({ title, description, busy, valid, onClose, onSave, children }: {
  title: string; description: string; busy: boolean; valid: boolean; onClose: () => void; onSave: () => void; children: ReactNode;
}) {
  const { t } = useT();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">{children}</div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("action.cancel")}</Button>
          <Button disabled={!valid || busy} onClick={onSave}>
            {busy && <Loader2 className="animate-spin" />}
            {t("action.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function VialsInput({ value, onChange, label }: { value: number; onChange: (v: number) => void; label: string }) {
  return (
    <Input
      inputMode="numeric"
      value={value || ""}
      placeholder="0"
      onChange={(e) => onChange(toCount(e.target.value))}
      aria-label={label}
      className="h-9 text-right tabular-nums"
    />
  );
}

function RemoveBtn({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const { t } = useT();
  return (
    <Button variant="ghost" size="icon-sm" aria-label={t("action.delete")} disabled={disabled} onClick={onClick} className="text-muted-foreground hover:text-destructive">
      <X />
    </Button>
  );
}

/* ---------------- delete (any document or request) ---------------- */
export function DeleteDialog({ refText, kind, id, onClose }: { refText: string; kind: "txn" | "request"; id: string; onClose: () => void }) {
  const { t } = useT();
  const { busy, run } = useManageRpc();
  const [reason, setReason] = useState("");
  async function remove() {
    const ok =
      kind === "txn"
        ? await run("rpc_txn_delete", () => ({ p_txn: Number(id), p_reason: reason.trim() || null }), t("mg.deleted", { ref: refText }))
        : await run("rpc_request_delete", () => ({ p_request: Number(id) }), t("mg.deleted", { ref: refText }));
    if (ok) onClose();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("mg.deleteTitle", { ref: refText })}</DialogTitle>
          <DialogDescription>{t("mg.deleteSub")}</DialogDescription>
        </DialogHeader>
        {kind === "txn" && (
          <div className="grid gap-1.5">
            <Label htmlFor="mg-reason">{t("mg.reason")}</Label>
            <Textarea id="mg-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} rows={2} />
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t("action.cancel")}</Button>
          <Button variant="destructive" disabled={busy} onClick={remove}>
            {busy && <Loader2 className="animate-spin" />}
            <Trash2 /> {t("action.delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------- transfer / redistribution ---------------- */
type TrLine = { itemId: string; batchId: string; vials: number };

export function EditTransferDialog({ tr, onClose }: { tr: Transfer; onClose: () => void }) {
  const { t } = useT();
  const { busy, run } = useManageRpc();
  const [to, setTo] = useState(tr.toId);
  const [received, setReceived] = useState(tr.status !== "DISPATCHED");
  const [lines, setLines] = useState<TrLine[]>(tr.lines.map((l) => ({ itemId: l.itemId, batchId: l.batchId, vials: l.vials })));
  const upd = (i: number, patch: Partial<TrLine>) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const targets = locations.filter((l) => (l.active || l.id === tr.toId) && l.id !== tr.fromId);
  const filled = lines.filter((l) => l.vials > 0);
  const dupLot = filled.some((l, i) => filled.findIndex((o) => o.batchId === l.batchId) !== i);
  const valid = !!to && filled.length > 0 && filled.every((l) => !!l.batchId) && !dupLot;

  const save = async () => {
    const ok = await run(
      "rpc_transfer_edit",
      () => ({
        p_txn: Number(tr.id),
        p_to: locDb(to),
        p_received: received,
        p_lines: filled.map((l) => ({ batch_id: Number(l.batchId), vials: l.vials })),
      }),
      t("mg.saved", { ref: tr.ref }),
    );
    if (ok) onClose();
  };

  return (
    <EditShell title={t("mg.editTitle", { ref: tr.ref })} description={t("mg.transferSub")} busy={busy} valid={valid} onClose={onClose} onSave={save}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label>{t("col.place")}</Label>
          <div className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-sm">{locById(tr.fromId).name}</div>
        </div>
        <div className="grid gap-1.5">
          <Label>{t("mg.to")}</Label>
          <Select value={to} onValueChange={setTo}>
            <SelectTrigger className="w-full min-w-0" aria-label={t("mg.to")}><SelectValue /></SelectTrigger>
            <SelectContent>{targets.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={received} onCheckedChange={(v) => setReceived(v === true)} />
        {t("mg.received")}
      </label>
      <ul className="grid gap-2">
        {lines.map((l, i) => {
          const lots = batches.filter((b) => b.itemId === l.itemId).sort((a, b) => a.expiry.localeCompare(b.expiry));
          return (
            <li key={i} className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_96px_36px] items-center gap-2">
              <Select value={l.itemId} onValueChange={(v) => upd(i, { itemId: v, batchId: "" })}>
                <SelectTrigger className="w-full min-w-0" aria-label={t("col.item")}><SelectValue placeholder={t("pick.item")} /></SelectTrigger>
                <SelectContent>{items.map((it) => <SelectItem key={it.id} value={it.id}>{it.name}</SelectItem>)}</SelectContent>
              </Select>
              <Select value={l.batchId} onValueChange={(v) => upd(i, { batchId: v })} disabled={!l.itemId}>
                <SelectTrigger className="w-full min-w-0 font-mono text-xs" aria-label={t("col.lot")}><SelectValue placeholder={t("col.lot")} /></SelectTrigger>
                <SelectContent>{lots.map((b) => <SelectItem key={b.id} value={b.id} className="font-mono text-xs">{b.lot} · {b.expiry}</SelectItem>)}</SelectContent>
              </Select>
              <VialsInput value={l.vials} onChange={(v) => upd(i, { vials: v })} label={`${itemById(l.itemId).name} ${t("col.vials")}`} />
              <RemoveBtn disabled={lines.length < 2} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} />
            </li>
          );
        })}
      </ul>
      <div className="flex items-center justify-between gap-2">
        <Button variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, { itemId: "", batchId: "", vials: 0 }])}><Plus /> {t("action.addLine")}</Button>
        <span className="text-sm text-muted-foreground tabular-nums">
          {num(filled.reduce((s, l) => s + l.vials, 0))} {t("col.vials").toLowerCase()} · {num(filled.reduce((s, l) => s + l.vials * itemById(l.itemId).packSize, 0))} {t("col.doses").toLowerCase()}
        </span>
      </div>
      {dupLot && <p className="text-sm text-destructive">{t("val.dupLot")}</p>}
    </EditShell>
  );
}

/* ---------------- receipt ---------------- */
type RcLine = { itemId: string; lot: string; expiry: string; vials: number };

export function EditReceiptDialog({ r, onClose }: { r: Receipt; onClose: () => void }) {
  const { t } = useT();
  const { busy, run } = useManageRpc();
  const [source, setSource] = useState(r.source);
  const [lines, setLines] = useState<RcLine[]>(
    r.lines.map((l) => ({ itemId: l.itemId, lot: batchById(l.batchId).lot, expiry: batchById(l.batchId).expiry, vials: l.vials })),
  );
  const upd = (i: number, patch: Partial<RcLine>) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const lineBad = (l: RcLine) => {
    if (!l.itemId || !l.lot.trim() || !l.expiry || l.vials <= 0) return true;
    const known = batches.find((b) => b.itemId === l.itemId && b.lot === l.lot.trim());
    return !!known && known.expiry !== l.expiry;
  };
  const valid = !!source.trim() && lines.length > 0 && lines.every((l) => !lineBad(l));

  const save = async () => {
    const ok = await run(
      "rpc_receive_edit",
      () => ({
        p_txn: Number(r.id),
        p_source: source.trim(),
        p_lines: lines.map((l) => ({ item_id: itemDb(l.itemId), lot: l.lot.trim(), expiry: l.expiry, vials: l.vials })),
      }),
      t("mg.saved", { ref: r.ref }),
    );
    if (ok) onClose();
  };

  return (
    <EditShell title={t("mg.editTitle", { ref: r.ref })} description={t("mg.receiptSub")} busy={busy} valid={valid} onClose={onClose} onSave={save}>
      <div className="grid gap-1.5 sm:max-w-sm">
        <Label htmlFor="mg-source">{t("rcv.source")}</Label>
        <Input id="mg-source" value={source} maxLength={100} onChange={(e) => setSource(e.target.value)} />
      </div>
      <ul className="grid gap-2">
        {lines.map((l, i) => (
          <li key={i} className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_150px_96px_36px] items-center gap-2">
            <Select value={l.itemId} onValueChange={(v) => upd(i, { itemId: v })}>
              <SelectTrigger className="w-full min-w-0" aria-label={t("col.item")}><SelectValue placeholder={t("pick.item")} /></SelectTrigger>
              <SelectContent>{items.map((it) => <SelectItem key={it.id} value={it.id}>{it.name}</SelectItem>)}</SelectContent>
            </Select>
            <Input value={l.lot} maxLength={40} onChange={(e) => upd(i, { lot: e.target.value.toUpperCase() })} aria-label={t("col.lot")} className="h-9 font-mono text-xs" />
            <Input type="date" value={l.expiry} onChange={(e) => upd(i, { expiry: e.target.value })} aria-label={t("col.expiry")} className="h-9" />
            <VialsInput value={l.vials} onChange={(v) => upd(i, { vials: v })} label={`${itemById(l.itemId).name} ${t("col.vials")}`} />
            <RemoveBtn disabled={lines.length < 2} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} />
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-between gap-2">
        <Button variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, { itemId: "", lot: "", expiry: "", vials: 0 }])}><Plus /> {t("action.addLine")}</Button>
        {lines.some(lineBad) && <span className="text-sm text-destructive">{t("val.fixLines")}</span>}
      </div>
    </EditShell>
  );
}

/* ---------------- request ---------------- */
type RqLine = { itemId: string; vials: number };

export function EditRequestDialog({ req, onClose }: { req: StockRequest; onClose: () => void }) {
  const { t } = useT();
  const { busy, run } = useManageRpc();
  const [note, setNote] = useState(req.note ?? "");
  const [lines, setLines] = useState<RqLine[]>(req.lines.map((l) => ({ itemId: l.itemId, vials: l.approvedVials ?? l.vials })));
  const upd = (i: number, patch: Partial<RqLine>) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const dup = lines.some((l, i) => lines.findIndex((o) => o.itemId === l.itemId) !== i);
  const valid = lines.length > 0 && lines.every((l) => l.itemId && l.vials > 0) && !dup;

  const save = async () => {
    const ok = await run(
      "rpc_request_edit",
      () => ({ p_request: Number(req.id), p_note: note.trim() || null, p_lines: lines.map((l) => ({ item_id: itemDb(l.itemId), vials: l.vials })) }),
      t("mg.saved", { ref: req.ref }),
    );
    if (ok) onClose();
  };

  return (
    <EditShell title={t("mg.editTitle", { ref: req.ref })} description={t("mg.requestSub")} busy={busy} valid={valid} onClose={onClose} onSave={save}>
      <p className="text-sm text-muted-foreground">{locById(req.fromId).name} → {locById(req.toId).name}</p>
      <ul className="grid gap-2">
        {lines.map((l, i) => (
          <li key={i} className="grid grid-cols-[minmax(0,1fr)_96px_36px] items-center gap-2">
            <Select value={l.itemId} onValueChange={(v) => upd(i, { itemId: v })}>
              <SelectTrigger className="w-full min-w-0" aria-label={t("col.item")}><SelectValue placeholder={t("pick.item")} /></SelectTrigger>
              <SelectContent>{items.map((it) => <SelectItem key={it.id} value={it.id}>{it.name}</SelectItem>)}</SelectContent>
            </Select>
            <VialsInput value={l.vials} onChange={(v) => upd(i, { vials: v })} label={`${itemById(l.itemId).name} ${t("col.vials")}`} />
            <RemoveBtn disabled={lines.length < 2} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} />
          </li>
        ))}
      </ul>
      <div className="flex items-center justify-between gap-2">
        <Button variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, { itemId: "", vials: 0 }])}><Plus /> {t("action.addLine")}</Button>
        {dup && <span className="text-sm text-destructive">{t("val.dupLot")}</span>}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="mg-note">{t("rq.note")}</Label>
        <Textarea id="mg-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} rows={2} />
      </div>
    </EditShell>
  );
}

/* ---------------- every request in scope, with edit / delete ---------------- */
const reqTone: Record<StockRequest["status"], Tone> = { PENDING: "warning", APPROVED: "success", PARTIALLY_APPROVED: "info", REJECTED: "danger", DISPATCHED: "neutral" };

export function AllRequestsCard() {
  const { t } = useT();
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<StockRequest | null>(null);
  const [deleting, setDeleting] = useState<StockRequest | null>(null);
  const needle = q.trim().toLowerCase();
  const all = [...requests].sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
  const list = all.filter(
    (r) => !needle || [r.ref, locById(r.fromId).name, locById(r.toId).name, ...r.lines.map((l) => itemById(l.itemId).name)].some((s) => s.toLowerCase().includes(needle)),
  );
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="border-b py-4">
        <CardTitle>{t("mg.allRequests")}</CardTitle>
        <CardDescription>{t("mg.allRequestsSub")}</CardDescription>
      </CardHeader>
      <div className="border-b p-3 sm:px-4">
        <div className="relative sm:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("hist.search")} aria-label={t("hist.search")} className="pl-8" />
        </div>
      </div>
      {all.length === 0 ? (
        <EmptyState title={t("mg.noRequests")} className="py-8" />
      ) : list.length === 0 ? (
        <EmptyState icon={Search} title={t("table.noMatch")} className="py-8" />
      ) : (
        <Paged rows={list}>{(page) => (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>{t("col.ref")}</TableHead>
                <TableHead>{t("col.route")}</TableHead>
                <TableHead>{t("col.items")}</TableHead>
                <TableHead>{t("col.requested")}</TableHead>
                <TableHead>{t("col.status")}</TableHead>
                <ActionsHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="font-mono text-xs whitespace-nowrap">{r.ref}</TableCell>
                  <TableCell className="text-muted-foreground"><span className="text-foreground">{locById(r.fromId).name}</span> → <span className="text-foreground">{locById(r.toId).name}</span></TableCell>
                  <TableCell className="max-w-64 truncate text-sm">
                    {r.lines.map((l) => `${itemById(l.itemId).name} ${l.approvedVials !== undefined && l.approvedVials !== l.vials ? `${l.approvedVials}/${l.vials}` : l.vials}`).join(", ")}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">{dateTime(r.requestedAt)}</TableCell>
                  <TableCell><StatusBadge tone={reqTone[r.status]}>{t(`rq.status.${r.status}`)}</StatusBadge></TableCell>
                  <TableCell>
                    <RowActions>
                      {r.status !== "DISPATCHED" && <RowAction label={t("action.edit")} onClick={() => setEditing(r)}><Pencil /></RowAction>}
                      <RowAction label={t("action.delete")} danger onClick={() => setDeleting(r)}><Trash2 /></RowAction>
                    </RowActions>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}</Paged>
      )}
      {editing && <EditRequestDialog req={editing} onClose={() => setEditing(null)} />}
      {deleting && <DeleteDialog refText={deleting.ref} kind="request" id={deleting.id} onClose={() => setDeleting(null)} />}
    </Card>
  );
}
