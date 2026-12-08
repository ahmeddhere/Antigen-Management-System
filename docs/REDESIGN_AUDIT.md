# Redesign audit — visual pass (2026-12-06)

Scope set by the owner: **look only**. No change to logic, data, RPC calls, role checks, routes or form fields.
Backup of every file before this pass: `.ui-backup-2026-12-06/` (the older `.redesign-backup/` is untouched).

## What the app had

- Clean shadcn base, Geist font, one cyan accent, status tokens (success / warning / destructive soft).
- Screens read `lib/live.ts` → `lib/model.ts` / `lib/data.ts`; writes go through `public.rpc_*`. Nothing here changed.
- Weak spots: flat cards (one faint shadow), table headers hard to tell from rows, tabs with low active contrast,
  plain login, top bar with only a title and search, small empty states, no page transition.

## What changed (files)

| File | Change |
|---|---|
| `web/app/globals.css` | New calm teal-blue palette, light + dark; `--info` token; elevation tokens (`shadow-card`, `shadow-raised`); larger radius; `page-in` entry animation; `dot-grid` utility. Reduced motion still respected. |
| `web/components/ui/card.tsx` | `shadow-card`, tighter title tracking. |
| `web/components/ui/button.tsx` | Primary gets subtle inner highlight; outline sits on card colour. |
| `web/components/ui/table.tsx` | Uppercase small header labels, softer row hover. |
| `web/components/ui/input.tsx` | Inputs on card colour so they stand out on muted surfaces. |
| `web/components/ui/tabs.tsx` | Bordered tab list, clear active tab. |
| `web/components/ui/sidebar.tsx` | Active item: raised pill + primary icon; inset panel bordered. |
| `web/components/common.tsx` | PageHeader with divider; StatusBadge tones with border (info uses `--info`); KpiCard with tone top bar and hover lift; richer EmptyState. |
| `web/components/app-shell.tsx` | Gradient brand mark; top bar breadcrumb (Administration › page), place + role chip, quick theme toggle; route fade-in (data refresh does not replay it); stronger nav count badge. |
| `web/components/screen-dashboard.tsx` | Greeting hero card; stronger task card; alerts with tinted icon tiles and arrow. Same data, same links. |
| `web/components/screen-login.tsx` | Split layout on wide screens: brand panel with inline cold-chain SVG (existing i18n keys only). Form untouched. |

No new dependency. No new i18n keys (reused `app.tagline`, `auth.title`, `auth.sub`, `menu.theme`, `nav.adminGroup`).

## Left out on purpose (would change behaviour or fields)

- Mobile bottom nav (owner declined), demo quick-fill on login, new dashboard KPIs/charts, data table with column visibility/pagination,
  transfer stepper/timeline, lot detail sheet, searchable selects. These add features or alter forms.
- Screens `stock`, `transfers`, `usage`, `reports`, `admin` pick up the new look through the shared primitives; their JSX is unchanged.
