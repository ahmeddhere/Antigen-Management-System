"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle, Bell, CheckCheck, CircleSlash, ClipboardCheck, Clock, Inbox, Loader2, PackageCheck, RefreshCw, Truck,
} from "lucide-react";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import { alertsFor, incomingFor, requestsToApprove, type Alert } from "@/lib/data";
import { TODAY, facilitiesMissingUsage } from "@/lib/model";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

type Tone = "red" | "amber" | "cold";
type Note = { key: string; tone: Tone; icon: typeof Bell; text: string; href: string };

const icons: Record<Alert["kind"], typeof Bell> = {
  stockout: CircleSlash, expiry: Clock, discrepancy: AlertTriangle, missing: ClipboardCheck, transit: Truck, request: Inbox,
};

const storeKey = (userId: string) => `epi.notifications.read.${userId}`;

function readSeen(userId: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(storeKey(userId)) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

/**
 * Bell in the top bar. Items are built from the same live data as the dashboard
 * (lib/live.ts → lib/data.ts), so each one is real and links to the screen that fixes it.
 * "Read" is kept per user in this browser; an item comes back as unread when its content changes
 * (a new delivery, another request, a lot closer to expiry).
 */
export function NotificationBell() {
  const { user, location, scope, version, reload } = useSession();
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [seen, setSeen] = useState<Set<string>>(() => (user ? readSeen(user.id) : new Set()));

  // keep several open tabs in step
  useEffect(() => {
    if (!user) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === storeKey(user.id)) setSeen(readSeen(user.id));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [user]);

  const notes = useMemo<Note[]>(() => {
    if (!user || !location) return [];
    const out: Note[] = [];
    const incoming = incomingFor(location.id);
    if (incoming.length) {
      out.push({
        key: `incoming:${incoming.map((x) => x.id).sort().join(",")}`,
        tone: "cold", icon: PackageCheck, href: "/transfers?tab=incoming",
        text: t("dash.task.incoming", { n: incoming.length }),
      });
    }
    const approvals = requestsToApprove(location.id);
    if (approvals.length) {
      out.push({
        key: `approve:${approvals.map((x) => x.id).sort().join(",")}`,
        tone: "cold", icon: Inbox, href: "/transfers?tab=requests",
        text: t("dash.task.approve", { n: approvals.length }),
      });
    }
    if (location.level === "FACILITY" && facilitiesMissingUsage.includes(location.id)) {
      out.push({ key: `usage:${TODAY}`, tone: "amber", icon: ClipboardCheck, href: "/usage", text: t("dash.task.usage") });
    }
    for (const a of alertsFor(location, scope)) {
      out.push({ key: `alert:${a.title}:${JSON.stringify(a.vars ?? {})}`, tone: a.tone, icon: icons[a.kind], href: a.href, text: t(a.title, a.vars) });
    }
    const order = { red: 0, amber: 1, cold: 2 };
    return out.sort((a, b) => order[a.tone] - order[b.tone]);
    // version: recompute after lib/live.ts refills the collections
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, location, scope, version, t]);

  const unread = notes.filter((n) => !seen.has(n.key)).length;

  const save = useCallback(
    (next: Set<string>) => {
      if (!user) return;
      // keep only keys that still exist, so the list never grows
      const live = new Set(notes.map((n) => n.key));
      const kept = [...next].filter((k) => live.has(k));
      localStorage.setItem(storeKey(user.id), JSON.stringify(kept));
      setSeen(new Set(kept));
    },
    [user, notes],
  );

  const markRead = (key: string) => save(new Set([...seen, key]));
  const markAll = () => save(new Set(notes.map((n) => n.key)));

  async function refresh() {
    setBusy(true);
    try {
      await reload();
    } finally {
      setBusy(false);
    }
  }

  if (!user || !location) return null;

  const label = unread ? `${t("bell.title")} · ${t("bell.unread", { n: unread })}` : t("bell.title");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative" aria-label={label} title={label}>
          <Bell />
          {unread > 0 && (
            <span
              aria-hidden
              className="absolute top-1 right-1 grid h-4 min-w-4 place-items-center rounded-full bg-destructive px-1 text-[10px] leading-none font-semibold text-white tabular ring-2 ring-background"
            >
              {unread > 9 ? "9+" : unread}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="w-[min(92vw,380px)] gap-0 overflow-hidden rounded-xl p-0 shadow-raised">
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">{t("bell.title")}</p>
            <p className="text-xs text-muted-foreground">{unread ? t("bell.unread", { n: unread }) : t("bell.allRead")}</p>
          </div>
          <Button variant="ghost" size="icon-sm" onClick={refresh} disabled={busy} aria-label={t("bell.refresh")} title={t("bell.refresh")}>
            {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          </Button>
          <Button variant="ghost" size="sm" onClick={markAll} disabled={!unread} className="text-xs">
            <CheckCheck /> {t("bell.markAll")}
          </Button>
        </div>

        {notes.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-10 text-center">
            <span className="mb-3 grid size-10 place-items-center rounded-full bg-success-soft text-success">
              <PackageCheck className="size-5" aria-hidden />
            </span>
            <p className="text-sm text-muted-foreground">{t("dash.noAlerts")}</p>
          </div>
        ) : (
          <ul className="max-h-[min(60vh,420px)] divide-y overflow-y-auto">
            {notes.map((n) => {
              const Icon = n.icon;
              const isNew = !seen.has(n.key);
              return (
                <li key={n.key}>
                  <Link
                    href={n.href}
                    onClick={() => {
                      markRead(n.key);
                      setOpen(false);
                    }}
                    className={cn("flex items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none", isNew && "bg-primary/[0.04]")}
                  >
                    <span
                      className={cn(
                        "mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg",
                        n.tone === "red" ? "bg-destructive-soft text-destructive" : n.tone === "amber" ? "bg-warning-soft text-warning" : "bg-info-soft text-info",
                      )}
                    >
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span className={cn("min-w-0 flex-1 text-sm leading-snug", isNew ? "text-foreground" : "text-muted-foreground")}>{n.text}</span>
                    {isNew && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" aria-label={t("bell.new")} />}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
