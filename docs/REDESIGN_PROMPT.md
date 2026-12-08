# Redesign prompt — Banadir EPI Stock

Act as a Senior UI/UX Designer and Frontend Engineer. Redesign **Banadir EPI Stock** (vaccine stock for Banadir Region: receive, request, transfer, daily usage, wastage, monthly reports) into a premium, professional public-health supply-chain app. UI only. Logic, data and database stay as they are.

## 0. Project facts (read first)

- App: `web/` — Next.js 16 App Router, React 19, TypeScript, Tailwind CSS 4, shadcn/ui (`radix-ui`), `lucide-react`, `recharts`, `sonner`, `vaul`, `cmdk`, `next-themes`, `tw-animate-css`. Web + mobile PWA (`web/public/manifest.webmanifest`).
- This Next.js has breaking changes. Read `node_modules/next/dist/docs/` before writing code (see `web/AGENTS.md`).
- Database: Supabase / PostgreSQL in `supabase/` (migrations, `seed.sql`). **Do not change the schema, RPCs or RLS.**
- Clients only read (RLS). Every write goes through `public.rpc_*`; every stock change goes through `app.stock_post()`. Keep it that way.
- Live data: `web/lib/live.ts` loads all data the user may see into the shapes the screens read (`web/lib/model.ts`, `web/lib/store.ts`, `web/lib/data.ts`). Screens must keep reading from there. No mock data.
- Session/roles: `web/lib/session.tsx`, route protection `web/proxy.ts`. Navigation: `web/lib/nav.ts`.
- Text: `web/lib/i18n.tsx` + `web/lib/messages`. Every new label goes through i18n, in every language there.
- Admin accounts API: `web/app/api/admin/users/route.ts` (server-only service role key). Do not touch its logic.
- A previous redesign attempt is backed up in `.redesign-backup/` — check it, do not overwrite it.

### Roles (each sees only its own place and allowed actions)

| Role | Place |
|---|---|
| ADMIN | Banadir Region (full admin) |
| Region store | Banadir Region |
| DCC (district cold chain) | e.g. Hodan DCC |
| Health facility | e.g. Hodan Health Center |

Navigation, dashboard and buttons must adapt to the role. Never show an action the role cannot do.

### Routes and screens to redesign

| Route | File | Screen component |
|---|---|---|
| `/login` | `web/app/login/page.tsx` | `screen-login.tsx` |
| `/` Dashboard | `web/app/(app)/page.tsx` | `screen-dashboard.tsx` |
| `/stock` | `web/app/(app)/stock/page.tsx` | `screen-stock.tsx` |
| `/transfers` | `web/app/(app)/transfers/page.tsx` | `screen-transfers.tsx` |
| `/usage` | `web/app/(app)/usage/page.tsx` | `screen-usage.tsx` |
| `/reports` | `web/app/(app)/reports/page.tsx` | `screen-reports.tsx` |
| `/admin/locations` `/admin/items` `/admin/users` `/admin/periods` `/admin/audit` | `web/app/(app)/admin/*` | `screen-admin.tsx` |
| Shell (sidebar, top bar) | `web/app/(app)/layout.tsx` | `app-shell.tsx` |

Shared pieces: `web/components/common.tsx`, `vvm.tsx` (vaccine vial monitor), `kbd.tsx`, `providers.tsx`, `web/components/ui/*`.

## 1. Audit first

- Read every screen, `lib/live.ts`, `lib/model.ts`, `lib/nav.ts`, `lib/session.tsx`, and `docs/PLAN.md`, `docs/DATABASE.md`.
- List each screen's data sources, every RPC it calls, every form and every role check.
- Note weak layouts, inconsistent spacing, missing states (loading, empty, error), and mobile problems.
- Write the audit to `docs/REDESIGN_AUDIT.md` before changing code.

## 2. Design system

- Calm, clinical, trustworthy look (Linear / Stripe level of polish). Not flashy.
- Define tokens once in the Tailwind/shadcn theme (`app/globals.css`): colors, radius, shadows, spacing, type scale. Light and dark mode via `next-themes`, on every screen.
- Status colors with clear meaning, used the same everywhere:
  - stock OK / low / stock-out / over-stock
  - expiry: OK / expiring soon / expired
  - VVM stage 1–4
  - transfer: requested / approved / rejected / sent / received / discrepancy
  - period: open / closed
- Never rely on color alone: pair with icon or text (WCAG AA contrast).
- Icons: `lucide-react` only.

## 3. App shell

- Collapsible sidebar (shadcn `sidebar.tsx`), grouped: Overview · Stock · Transfers · Usage & Wastage · Reports · Administration (ADMIN only).
- Top bar: current place + role, active month/period, global search / command palette (`cmdk`, `Ctrl+K`), theme toggle, language switch, user menu, sign out.
- Breadcrumbs on deep pages.
- Mobile: bottom navigation or drawer (`vaul`), large tap targets, works as installed PWA.

## 4. Dashboard (real data from `lib/live.ts`)

Show only what the role's place may see:

- KPI cards: total doses in stock, received this month, sent/distributed, used, wasted (wastage rate).
- Alerts: low stock / stock-out by item, lots expiring soon, expired lots, VVM stage 3–4.
- Pending work: requests waiting approval, transfers to send, transfers to receive/confirm, open discrepancies, missing daily usage entries.
- Charts (`recharts` through shadcn `chart.tsx`): stock by item, received vs used vs wasted over months, wastage by reason, months-of-stock per item.
- Recent activity timeline (from audit/transactions the user can read).
- Each card links to the screen that fixes it.

## 5. Screens

- **Stock**: stock by item and lot (batch, expiry, VVM, quantity, location). Search, sort, filter (item, expiry status, VVM), pagination. Lot detail in a slide-over sheet with movement history. Receive stock flow (`rpc_receive`).
- **Transfers**: tabs for requests, outgoing, incoming, discrepancies. Request create / approve / reject (`rpc_request_create`, `rpc_request_decide`, `rpc_request_approve_send`), send / redistribution / monthly distribution (`rpc_dispatch`), receive and confirm with differences (`rpc_confirm`), resolve differences (`rpc_resolve_discrepancy`). Show each transfer as a status stepper with a timeline.
- **Usage & wastage**: daily usage entry (`rpc_usage_save`), DCC late entry, one correction within 2 hours (`rpc_usage_edit`) — show the remaining edit window clearly. Wastage entry with reason. Remarks (`rpc_remark_save`). Diluent follows its antigen automatically; supplies are entered by hand — keep this rule and make it visible in the form.
- **Reports**: R1–R4 using `rpc_report_stock` and `rpc_report_distribution` where wired. Filters (month, place, item), table + chart view, print / export. Where numbers are still demo-only, label them "Preview data" — do not fake them.
- **Admin** (ADMIN only, enforced in DB by `app.require_admin()`):
  - Locations (`rpc_location_save` / `rpc_location_delete`), hierarchy Region → DCC → Health facility.
  - Items and lots (`rpc_item_save`, `rpc_item_delete`, `rpc_batch_update`, `rpc_batch_delete`).
  - Users via `/api/admin/users` (create, email, password, delete/deactivate). Delete only works for records without history — explain this in the UI and offer deactivate.
  - Periods: month close / reopen (`rpc_period_close`, `rpc_period_reopen`) with confirmation.
  - Audit log: searchable, filterable timeline.
- **Login**: clean branded page, demo-account quick fill only when `NEXT_PUBLIC_DEMO_PASSWORD` is set.

## 6. Components (reuse `web/components/ui`, add shadcn ones only when needed)

- One reusable data table: search, sort, filters, pagination, column visibility, empty state, mobile card layout.
- Forms: labels, inline validation, searchable selects (item, lot, location via `cmdk`/command), date picker, quantity inputs with units (doses/vials).
- Dialog for confirmations of destructive or final actions (send, confirm, close month, delete).
- Sheet (slide-over) for details and edit forms; drawer on mobile.
- `sonner` toasts for every RPC result; show friendly errors from `web/lib/errors.ts`.
- Status badges, VVM indicator (`vvm.tsx`), skeleton loaders, empty states, activity timeline.

## 7. Images and motion

- Images only where they help: login and empty states (vaccine cold chain, vials, health workers). Use local optimized files in `web/public` via `next/image`, with alt text. No heavy stock-photo pages.
- Motion: subtle and fast. Use `tw-animate-css` and CSS transitions first. Add `motion` (Framer Motion) only if truly needed. Page fade, sidebar collapse, dialog/sheet transitions, hover/press feedback, chart entry. Respect `prefers-reduced-motion`.

## 8. Rules

- Keep all features, routes, RPC calls, role checks and business rules.
- No schema, migration, RPC or RLS changes. No mock data.
- No new dependency unless it clearly removes work; say why.
- Accessibility: keyboard navigation, focus rings, ARIA labels, AA contrast.
- Performance: server components where possible, no layout shift, small bundles.

## 9. Test after implementation

1. `npx supabase start`, then `cd web && npm run dev -- -p 3100`.
2. Sign in as each demo role (see `README.md`) and open every screen.
3. Run each write flow end to end: receive, request → approve → send → receive/confirm with difference → resolve, usage save + correction, wastage, admin CRUD, month close/reopen, user create/deactivate.
4. After writes: `select * from app.check_invariants();` must return no rows.
5. Check light/dark, and widths 375 / 768 / 1280.
6. `npm run lint` and `npm run build` must pass.
7. Report what was tested, what passed, and anything not verified.
