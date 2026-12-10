"use client";
import { useState } from "react";
import { CalendarDays } from "lucide-react";
import type { DateRange as DayRange } from "react-day-picker";
import { useT } from "@/lib/i18n";
import { TODAY } from "@/lib/model";
import { date } from "@/lib/format";
import { PRESETS, daysIn, matchPreset, presetRange, type DateRange } from "@/lib/range";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/** "YYYY-MM-DD" <-> local Date at midnight */
const toDate = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const toIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** first day of the month before, so the range's last month sits on the right */
const leftMonth = (iso: string) => {
  const d = toDate(iso);
  return new Date(d.getFullYear(), d.getMonth() - 1, 1);
};

export function rangeText(r: { from: string; to: string }) {
  return r.from === r.to ? date(r.from) : `${date(r.from)} – ${date(r.to)}`;
}

export function DateRangePicker({ value, onChange, className }: { value: DateRange; onChange: (r: DateRange) => void; className?: string }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  /** true after the first click of a hand-picked range */
  const [picking, setPicking] = useState(false);
  const [month, setMonth] = useState(() => leftMonth(value.to));

  function openChange(o: boolean) {
    if (o) {
      setDraft(value);
      setPicking(false);
      setMonth(leftMonth(value.to));
    }
    setOpen(o);
  }

  function select(r: DayRange | undefined, day: Date) {
    // a fresh click after a finished range starts a new one
    if (!picking || !r?.from) {
      const d = toIso(day);
      setDraft({ from: d, to: d, preset: matchPreset(d, d) });
      setPicking(true);
      return;
    }
    const from = toIso(r.from);
    const to = toIso(r.to ?? r.from);
    setDraft({ from, to, preset: matchPreset(from, to) });
    setPicking(false);
  }

  return (
    <Popover open={open} onOpenChange={openChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${t(`range.${value.preset}`)}: ${rangeText(value)}`}
          title={`${t(`range.${value.preset}`)}: ${rangeText(value)}`}
          className={cn(
            "inline-flex h-9 items-center gap-2 rounded-full border bg-card px-3.5 text-sm font-medium text-muted-foreground shadow-xs tabular transition-[color,box-shadow,border-color]",
            "hover:border-primary/40 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none",
            open && "border-primary/60 text-brand ring-[3px] ring-primary/15",
            className,
          )}
        >
          <CalendarDays className="size-4" aria-hidden />
          <span className="text-foreground">{value.preset === "custom" ? rangeText(value) : t(`range.${value.preset}`)}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="w-auto max-w-[calc(100vw-1.5rem)] rounded-xl p-0 shadow-raised">
        <div className="flex flex-wrap items-center gap-1 border-b p-3">
          {PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => {
                const r = presetRange(p);
                setDraft(r);
                setPicking(false);
                setMonth(leftMonth(r.to));
              }}
              className={cn(
                "h-7 rounded-md border px-2.5 text-xs whitespace-nowrap transition-colors",
                draft.preset === p ? "border-primary/30 bg-brand-soft font-semibold text-brand" : "text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              {t(`range.${p}`)}
            </button>
          ))}
        </div>

        <Calendar
          mode="range"
          numberOfMonths={2}
          month={month}
          onMonthChange={setMonth}
          endMonth={toDate(TODAY)}
          selected={{ from: toDate(draft.from), to: toDate(draft.to) }}
          onSelect={select}
          disabled={{ after: toDate(TODAY) }}
          className="rounded-lg"
        />

        <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/30 px-3 py-2">
          <p className="text-[11px] text-muted-foreground">
            {picking ? (
              t("range.pickEnd")
            ) : (
              <>
                {t("range.label")}: <span className="font-medium text-foreground tabular">{rangeText(draft)}</span>
                <span className="ml-1.5">· {t("range.days", { n: daysIn(draft) })}</span>
              </>
            )}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" className="h-7 px-2.5 text-xs" onClick={() => setOpen(false)}>{t("action.cancel")}</Button>
            <Button
              size="sm"
              className="h-7 px-3 text-xs"
              onClick={() => {
                onChange(draft);
                setOpen(false);
              }}
            >
              {t("range.apply")}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
