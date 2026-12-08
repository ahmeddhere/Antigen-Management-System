"use client";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { itemById } from "@/lib/model";
import { num } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

/** The page name already shows in the top bar, so the title stays for screen readers only; action buttons keep their place. */
export function PageHeader({ title, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <>
      <h1 className="sr-only">{title}</h1>
      {actions && <div className="mb-4 flex flex-wrap justify-end gap-2">{actions}</div>}
    </>
  );
}

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
const toneCls: Record<Tone, string> = {
  neutral: "border-border bg-muted text-muted-foreground",
  info: "border-info/15 bg-info-soft text-info",
  success: "border-success/15 bg-success-soft text-success",
  warning: "border-warning/20 bg-warning-soft text-warning",
  danger: "border-destructive/15 bg-destructive-soft text-destructive",
};
const dotCls: Record<Tone, string> = {
  neutral: "bg-muted-foreground",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
};

export function StatusBadge({ tone = "neutral", children, dot = true, className }: { tone?: Tone; children: ReactNode; dot?: boolean; className?: string }) {
  return (
    <Badge variant="outline" className={cn("gap-1.5 rounded-full px-2 font-medium", toneCls[tone], className)}>
      {dot && <span className={cn("size-1.5 rounded-full", dotCls[tone])} aria-hidden />}
      {children}
    </Badge>
  );
}

export function KpiCard({
  label, value, hint, icon: Icon, tone = "neutral",
}: { label: string; value: string; hint?: ReactNode; icon?: LucideIcon; tone?: Tone }) {
  return (
    <Card className="relative gap-0 overflow-hidden py-0 transition-shadow duration-200 hover:shadow-raised">
      <span aria-hidden className={cn("absolute inset-x-0 top-0 h-0.5", tone === "neutral" ? "bg-transparent" : dotCls[tone])} />
      <CardContent className="p-4 sm:p-5">
        <div className="flex items-start justify-between gap-2">
          <p className="text-[13px] font-medium text-muted-foreground">{label}</p>
          {Icon && (
            <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg border", tone === "neutral" ? "border-border bg-muted text-muted-foreground" : toneCls[tone])}>
              <Icon className="size-4" aria-hidden />
            </span>
          )}
        </div>
        <p className="mt-3 text-[1.75rem] leading-none font-semibold tracking-tight tabular">{value}</p>
        {hint && <p className="mt-2 text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}

/** doses as the main figure, packs underneath */
export function Qty({ itemId, doses, align = "end" }: { itemId: string; doses: number; align?: "start" | "end" }) {
  const { t } = useT();
  const it = itemById(itemId);
  const packs = doses / it.packSize;
  const packWord = it.packUnit === "vial" ? "unit.vials" : it.packUnit === "box" ? "unit.boxes" : "unit.pcs";
  return (
    <span className={cn("inline-flex flex-col leading-tight tabular", align === "end" ? "items-end" : "items-start")}>
      <span className="font-medium">{num(doses)}</span>
      <span className="text-xs text-muted-foreground">
        {Number.isInteger(packs) ? num(packs) : packs.toFixed(1)} {t(packWord)}
      </span>
    </span>
  );
}

export function EmptyState({ icon: Icon, title, description, action, className }: { icon?: LucideIcon; title: string; description?: string; action?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center px-6 py-12 text-center", className)}>
      {Icon && (
        <span className="relative isolate mb-4 grid size-12 place-items-center rounded-2xl border bg-card text-muted-foreground shadow-card">
          <span aria-hidden className="absolute -inset-3 -z-10 rounded-3xl bg-muted/60" />
          <Icon className="size-5" aria-hidden />
        </span>
      )}
      <p className="font-medium">{title}</p>
      {description && <p className="mt-1 max-w-sm text-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** the largest count one field takes; the database refuses more (app.max_qty) */
export const MAX_QTY = 1_000_000;
/** a typed count: whole, not negative, not above MAX_QTY */
export const toCount = (raw: string) => Math.min(MAX_QTY, Math.max(0, Math.floor(Number(raw) || 0)));

/** A short message under a field that says what is wrong with it. */
export function FieldError({ id, children, className }: { id?: string; children?: ReactNode; className?: string }) {
  if (!children) return null;
  return <p id={id} role="alert" className={cn("text-xs text-destructive", className)}>{children}</p>;
}

/** User types whole vials (packs); the dose equivalent shows next to it. */
export function VialDoseInput({
  itemId, value, onChange, max, label, className,
}: { itemId: string; value: number; onChange: (v: number) => void; max?: number; label?: string; className?: string }) {
  const { t } = useT();
  const it = itemById(itemId);
  const over = max !== undefined && value > max;
  const packWord = t(it.packUnit === "vial" ? "unit.vials" : it.packUnit === "box" ? "unit.boxes" : "unit.pcs");
  const baseWord = t(it.baseUnit === "dose" ? "unit.doses" : "unit.pcs");
  return (
    <div className={cn("flex items-center gap-2.5", className)}>
      <div className="relative">
        <Input
          type="number"
          inputMode="numeric"
          min={0}
          aria-label={label ?? `${it.name} ${packWord}`}
          aria-invalid={over || undefined}
          value={value || ""}
          placeholder="0"
          onChange={(e) => onChange(toCount(e.target.value))}
          onWheel={(e) => e.currentTarget.blur()}
          className="h-9 w-28 pr-12 text-right tabular"
        />
        <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">{packWord}</span>
      </div>
      <span className={cn("text-xs whitespace-nowrap tabular", over ? "text-destructive" : "text-muted-foreground")}>
        {num(value * it.packSize)} {baseWord}
      </span>
    </div>
  );
}

export function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium tabular">{value}</dd>
    </div>
  );
}
