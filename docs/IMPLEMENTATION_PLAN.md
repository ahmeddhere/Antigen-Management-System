# Implementation Plan — Antigen (Vaccine) Management System

**Complexity:** Large · **Stack:** Next.js (web + mobile PWA) → Supabase (PostgreSQL, Auth, RLS, RPC, Realtime) · **Deploy:** Supabase Cloud / self-hosted + Vercel / Node
**Xiriir:** [PLAN.md](PLAN.md) (go'aannada) · [DATABASE.md](DATABASE.md) (tables-ka)

> **2026-11-28 — stack waa la beddelay:** Flutter + FastAPI + MySQL → **Next.js (web + mobile PWA) + Supabase**. Go'aannada: (1) Flutter **lama isticmaalayo** (code-kii hore `vaccine-ms/` lama taabanayo) · (2) mobile = PWA isla Next.js · (3) stock engine = **Postgres functions (plpgsql)** · (4) **frontend marka hore** (mock data), Supabase kadib.

---

## 1. Requirements (dib u sheegid)

### Nidaamka
- Hal gobol (Banadir). Kala-sarreyn: **Region → DCC (19) → HF / Private hospital**; **Government hospitals → Region toos**.
- Place kasta = **hal store**; place kasta = **users badan**.
- **Xisaabta oo dhan = DOSES.** Receive / Transfer / Redistribution: user-ku **vials** ayuu qoraa → app-ka ayaa doses u beddela (packs × pack_size).
- Items + units + pack size + accessory rules: **Admin ayaa geliya**.
- Lot/batch + expiry ayaa lala socdaa; FEFO ayaa la soo jeediyaa.

### Dhaqdhaqaaqa stock-ga
| Foom | Cidda | Gelinta | Xeerar |
|---|---|---|---|
| Receive | Region | vials | ka timid UNICEF/Federal; lot cusub → batch cusub |
| Transfer | Region → DCC / Gov hospital · DCC → HF / Private hospital | vials | **Request → Approve → Dispatch → Confirm**; DCC → HF: request **khasab**; request la'aan = Region/Admin oo kaliya; Region/Admin: **monthly distribution** (bulk, sabab la'aan); in transit ilaa confirm; farqi → discrepancy; diluent toos ah, syringes gacan |
| Redistribution | DCC (HF↔HF) · Region (DCC↔DCC, Gov hospital↔DCC) | vials | labada store = children tooska ah ee xarunta samaynaysa |
| Usage | HF / Hospital | doses: **total, wastage, good** | **MAANTA kaliya**, hal mar maalintii · edit **hal mar, ≤ 2 saac** · delete = Admin kaliya · illaawid → **DCC late entry** (calaamad + cidda + xarunta) · syringes/diluent si toos ah |
| Wastage | dhammaan heerarka | doses | sabab: VVM / Expired / Broken |
| Cancel | Admin kaliya | — | tirtir ma jiro: CANCELLED + reversal ledger |

### Amniga
- **Roles + Permissions (A+B):** role = default; Admin wuxuu qof gaar ah wax u dari / ka saari karaa.
- **Location scope:** user-ku wuxuu taabtaa oo kaliya place-kiisa + meelaha ka hooseeya — **RLS ayaa xaqiijiya** (ma aha client-ka).
- Users-ka **Admin ayaa sameeya** (sign-up ma jiro — Supabase Auth public sign-up = dami).

### Reports
- **R1** District monthly (Start · Received · Redist in/out · Sub total · Used · Wastage · Balance · DCC balance · All HF balance · Remark) — sida sheet-ka "Hodon"
- **R2** Region Summary (DCC-yada + Government hospitals + Region store)
- **R3** Distribution matrix (DCC × item) — sida "Details"
- **R4** EPI Logistics (syringes, safety boxes, passports…)
- Excel export · Start-ka bishu = closing-kii hore (toos) · **Month closing = Admin**

### UI
- English + Soomaali · **Hal Next.js app**: telefoon (HF-yada — usage, incoming, stock; bottom nav, PWA) + desktop (dashboard, transfers, reports, admin; sidebar)

---

## 2. Codebase patterns
Mashruucan waa **folder cusub** (`vaccine-nextjs/`). Code-kii hore (`../vaccine-ms/`: FastAPI `backend/` + Flutter `app/`) **lama taabanayo** — waa tixraac kaliya:
- `vaccine-ms/backend/` — xeerarka ganacsiga (stock engine, usage posting, accessories, scope, permissions) + tests → waxaa loo turjumayaa plpgsql + pgTAP.
- `vaccine-ms/app/` (Flutter) — tixraac UI (screens, flows, en/so qoraalka). Flutter **lama sii wado**.
- Conventions cusub: `docs/CONVENTIONS.md` (W0.7).

---

## 3. Architecture

```
vaccine-ms/
├── supabase/
│   ├── config.toml
│   ├── migrations/               SQL (Supabase CLI)
│   │   ├── 001_core.sql          enums, locations, profiles (role + permission_overrides), audit_log
│   │   ├── 002_catalog.sql       items, item_accessory_rules, batches
│   │   ├── 003_stock.sql         stock_transactions, lines, ledger, balance, periods
│   │   ├── 004_flow.sql          stock_requests (+lines), usage_lines, transfer_discrepancies, report_remarks
│   │   ├── 010_app_helpers.sql   app.today(), app.scope_ids(), app.role_perms(), app.has_perm(), app.settings()
│   │   ├── 020_stock_engine.sql  ⭐ app.stock_post() / app.stock_reverse() — hal meel oo kaliya oo stock beddesha
│   │   ├── 030_rpc_*.sql         rpc_receive, rpc_request_*, rpc_dispatch, rpc_confirm, rpc_redistribute, rpc_usage_*, rpc_wastage, rpc_cancel, rpc_period_*
│   │   ├── 040_rls.sql           RLS policies (SELECT = scope; INSERT/UPDATE/DELETE = ma jiro → RPC kaliya)
│   │   ├── 050_reports.sql       app.report_r1() … r4() (server-side aggregation)
│   │   └── 060_cron.sql          pg_cron: invariant check, transit reminder
│   ├── seed.sql                  permissions + 4 roles + region (first Admin = script gooni ah)
│   └── tests/                    pgTAP (unit + RLS + golden reports)
├── web/                          Next.js (App Router, TypeScript)
│   ├── public/manifest.webmanifest + sw.js   PWA (install, offline shell)
│   ├── app/[locale]/             (auth)/login · dashboard · stock · transfers · usage · reports · admin/{locations,items,users,periods,audit}
│   ├── app/api/reports/[id]/xlsx Route Handler → exceljs
│   ├── lib/supabase/             server.ts, client.ts, middleware.ts (@supabase/ssr), admin.ts (service_role, server kaliya)
│   ├── lib/units.ts              vials ↔ doses (UI preview; xisaabta dhabta ah = DB)
│   ├── components/               shadcn/ui + VialDoseInput, LotPicker (FEFO), LinesEditor
│   ├── messages/                 en.json, so.json (next-intl)
│   └── tests/                    Vitest + Playwright
└── docs/                         PLAN.md, DATABASE.md, CONVENTIONS.md, AUDIT.md
```

**Mabda'a ugu muhiimsan:** stock-ga waxaa beddela oo kaliya `app.stock_post()` (plpgsql) — hal Postgres transaction, `SELECT … FOR UPDATE` on `stock_balance` (sorted → deadlock la'aan), qor `stock_ledger`, cusbooneysii `stock_balance`, hubi `periods` OPEN. RPC kasta isaga ayuu wacaa. **Client-ku (Next.js) marna toos uma qoro tables-ka** — RLS waxay siisaa `SELECT` kaliya; RPC-yadu waa `SECURITY DEFINER` oo gudaha ka hubiya `app.has_perm()` + scope.

**Error format:** RPC kasta wuxuu tuuraa `RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = '<CODE>', DETAIL = '<json>'` (tusaale `REQUEST_REQUIRED`, `INSUFFICIENT_STOCK`, `PERIOD_CLOSED`, `USAGE_EXISTS`, `EDIT_WINDOW_EXPIRED`) → client-ku wuxuu u beddelaa `{code, message, details}` + turjumaad en/so.

---

## 4. Wejiyada (Phases)

### Weji F — Frontend (mock data) ⭐ HADDA
UI-ga oo dhan marka hore, xog tijaabo ah (`lib/mock/`), si user-ku u arko oo u ansixiyo flow kasta ka hor backend-ka. Data layer = `lib/data/*.ts` (interface hal meel) → hadhow Supabase RPC lagu beddelo, screens-ku isma beddelaan.
| # | Task | Validate |
|---|---|---|
| F.1 | Next.js 15 + TS + Tailwind + shadcn/ui, design tokens (light/dark), fonts | `npm run build` |
| F.2 | i18n en/so (cookie), app shell: sidebar (desktop) + bottom nav (telefoon), role switcher (demo) | manual |
| F.3 | Login, Dashboard (KPIs, alerts, charts) | manual |
| F.4 | Stock ("Where is it" tree, lots/expiry), Transfers (receive, requests, send, incoming/confirm, discrepancies) | manual |
| F.5 | Usage (maanta, total/good/wastage auto-check), Reports (R1–R4 preview) | manual |
| F.6 | Admin: Locations, Items, Users, Month closing, Audit log | manual |

### Weji 0 — Setup (Low · ~2 maalmood)
| # | Task | Validate |
|---|---|---|
| 0.1 | Folder cusub `vaccine-nextjs/` (✅); Supabase CLI `supabase init` + `supabase start` (local Docker) | Studio local furmaa; `supabase status` |
| 0.2 | Supabase project (cloud dev) + `.env.local` (URL, anon key; service_role = server kaliya) | `.env.example` cusub; secrets git kuma jiraan |
| 0.3 | Migration 001 (enums + core tables) | `supabase db reset` green |
| 0.4 | pgTAP setup (`supabase test db`) + CI (GitHub Actions: db reset + tests) | tests green |
| 0.5 | Next.js project (`web/`): TS, Tailwind, shadcn/ui, next-intl en/so, `@supabase/ssr`, ESLint, Vitest, Playwright | `npm run dev` + `npm test` |
| 0.6 | PWA: manifest, icons, service worker (offline shell), mobile layout (bottom nav) | Lighthouse PWA · install Android Chrome |
| 0.7 | `CONVENTIONS.md`: SQL (naming, RPC, error codes), Next.js (folders, server actions, data layer) | review |

### Weji 1 — Auth, Locations, Users, Permissions (Medium · ~5 maalmood)
| # | Task | Validate |
|---|---|---|
| 1.1 | Tables: `locations` (goob = bakhaar), `profiles` (FK `auth.users`, `role` enum, `permission_overrides` jsonb), `audit_log` — [DATABASE.md v2](DATABASE.md) | `supabase db reset` |
| 1.2 | Location rules (trigger / CHECK): HF→DCC; Gov hospital→Region; Private hospital→DCC; DCC→Region | pgTAP (rule la jebiyo → exception) |
| 1.3 | `app.scope_ids()` (recursive CTE, `STABLE`) | pgTAP: Hodan DCC ma arko Wadajir |
| 1.4 | `app.has_perm(code)`: `permission_overrides` haddii jiro, haddii kale `app.role_perms(role)` | pgTAP |
| 1.5 | Auth: **email + password** (Supabase Auth email provider; Admin ayaa abuura `email_confirm: true`, xaqiijin email looma baahna), `profiles.email` UNIQUE; public sign-up = dami; `is_active=false` → ban + RLS waxba; Admin reset password (server action) | Vitest/Playwright: login, user xiran → 401 |
| 1.6 | Seed: permissions + 4 default roles + region; first Admin = `web/scripts/create-admin.ts` (service_role) | `supabase db reset` + script |
| 1.7 | Admin: RPC/server actions — CRUD locations, users (role + overrides) → `audit_log` (trigger) | pgTAP + audit rows |
| 1.8 | RLS policies core tables + **RLS test**: role kasta, user kasta → kaliya scope-kiisa | pgTAP (`set local role authenticated` + `request.jwt.claims`) |
| 1.9 | Next.js: login, app shell (menu by permissions), language switch, Admin: locations tree + users | manual web |

### Weji 2 — Master data (Low–Medium · ~3 maalmood)
| # | Task | Validate |
|---|---|---|
| 2.1 | `items` (type, parent, base_unit/pack_unit enum, pack_size, sort_order), `item_accessory_rules`, `batches` | migration |
| 2.2 | Validation (CHECK / trigger): diluent waa inuu leeyahay parent antigen; pack_size ≥ 1 | pgTAP |
| 2.3 | Next.js Admin: items, accessory rules (preview: "52 dose BCG → …") | manual |
| 2.4 | **Test seed** (Excel July 2026): 19 DCC, hospitals, 11 items — tijaabo kaliya (`supabase/seed_demo.sql`, **production marna**) | seed |

### Weji 3 — Stock engine ⭐ (High · ~5 maalmood)
| # | Task | Validate |
|---|---|---|
| 3.1 | `stock_transactions`, `stock_transaction_lines`, `stock_ledger`, `stock_balance` (CHECK ≥ 0), `periods` | migration |
| 3.2 | `app.stock_post(txn_id, movements jsonb)` — lock balances (ORDER BY location_id, batch_id → `FOR UPDATE`), hubi ≥ 0, ledger + balance (upsert), period OPEN | pgTAP |
| 3.3 | `app.stock_reverse(txn_id)` (cancel / edit) | pgTAP: balance waa soo noqdaa |
| 3.4 | `app.vials_to_doses()`; `app.usage_accessories()` (logic-ka `legacy/backend` `usage_posting.py` ka turjun) | pgTAP (BCG 60 dose → 3 vials → 3 diluent, 52 × 0.05ml, 3 × 5ml) |
| 3.5 | **Concurrency test**: 20 transfer isku mar oo isku batch (Node script, 20 connection `pg`) → stock marna < 0 ma noqdo | script + CI |
| 3.6 | Invariant: `app.check_invariants()` SUM(ledger) == balance (location × batch) — pg_cron habeen kasta → `audit_log` + alert Admin | pgTAP + cron |

### Weji 4 — Receive, Request/Approve, Dispatch/Confirm, Redistribution (High · ~8 maalmood)
| # | Task | Validate |
|---|---|---|
| 4.1 | `rpc_receive` (Region): lot/expiry/vials/condition; DAMAGED → wastage (default) | pgTAP |
| 4.2 | `rpc_request_create` (child), `rpc_request_decide` approve / partial / reject (parent); list = view + RLS | pgTAP (child kale → exception FORBIDDEN; approve beddel tirada) |
| 4.3 | `rpc_dispatch`: request-ka (DCC = khasab, `REQUEST_REQUIRED`) ama request la'aan (Region/Admin oo kaliya), children-only, FEFO lot, diluent auto-line, vials→doses → TRANSFER_OUT, status DISPATCHED | pgTAP |
| 4.4 | `rpc_confirm`: received_vials line kasta (≤ sent) → TRANSFER_IN; farqi → `transfer_discrepancies` + notification | pgTAP (400 → 300 → +300, discrepancy 100) |
| 4.5 | `rpc_discrepancy_resolve` (parent/Admin): RETURNED_TO_SENDER / LOST / FOUND | pgTAP (ledger sax) |
| 4.5b | **Monthly distribution** (Region/Admin): matrix DCC/Gov hospital × item → `rpc_distribution_dispatch` (hal transaction, transfer gooni ah meel kasta, isku `batch_ref`) | pgTAP (23 meel × 11 item → 23 transfers) |
| 4.6 | `rpc_redistribute`: dispatch → confirm (request la'aan); `initiated_by_location_id` | pgTAP |
| 4.7 | `v_in_transit` + `v_alerts` (in transit > 3 maalmood, discrepancy, request) + **Realtime** on `stock_transactions` | pgTAP + manual |
| 4.8 | Next.js: `VialDoseInput`, LotPicker (FEFO), Request, Approve, Dispatch, Monthly distribution matrix, Confirm receipt, Discrepancies, In transit | Playwright |
| 4.9 | Mobile (PWA): Incoming + **Confirm receipt** (line kasta: la diray vs la helay), Request (HF) | manual telefoon |

### Weji 5 — Usage, Wastage, Cancel (High · ~5 maalmood)
| # | Task | Validate |
|---|---|---|
| 5.1 | `rpc_usage_create`: date = `app.today()` (Africa/Mogadishu); UNIQUE (facility, date); total = good + wastage; vaccine stock check (adag); accessories auto (jilicsan → `meta.shortfalls` → `v_alerts` DCC) | pgTAP (shalay/berri → exception; labaad → `USAGE_EXISTS`; syringe yar → ok + shortfall) |
| 5.1b | PWA: usage draft ku kaydsan telefoonka (IndexedDB) + auto-retry ("⏳ waa la sugayaa internet"); idempotency key (client UUID) → laba jeer lama gelin | manual (internet dami → xogtu ma lumayso) |
| 5.2 | `rpc_usage_edit`: edit_count ≤ 1 & ≤ 2h (`app.settings()`) → reverse + repost + audit | pgTAP (saac 3aad → `EDIT_WINDOW_EXPIRED`) |
| 5.3 | `rpc_usage_late_entry` (DCC, `usage.late_entry`): taariikh hore (bisha OPEN), facility child-kiisa; `is_late_entry`, `entered_by_location_id` | pgTAP |
| 5.4 | Wastage: (a) usage foomka — waste_opened_vial / vvm / expired / broken; VVM/expired/broken accessories ma jaraan · (b) `rpc_wastage` DCC/Region: Stock → lot → Wastage | pgTAP |
| 5.5 | `rpc_cancel` (Admin): CANCELLED + reverse + audit | pgTAP |
| 5.6 | Mobile (PWA): Usage tab (antigen kasta: total, good, wastage 4 sabab, auto-check), edit countdown | manual telefoon |
| 5.7 | Next.js: Usage list + DCC late entry (sub-tab) | Playwright |

### Weji 6 — Stock views, Dashboard, Alerts (Medium · ~4 maalmood)
| # | Task | Validate |
|---|---|---|
| 6.1 | Views: store × item × batch (doses + vials), filters, scope (RLS) | pgTAP |
| 6.1b | **"Where is it" (Admin/Region)**: `app.where_is(item_id)` → Region + DCC kasta + HF kasta + in transit, tree drill-down | pgTAP (wadarta tree = SUM stock_balance + in transit) |
| 6.2 | `app.dashboard()`: totals Region/DCC, received vs used (6 bilood), wastage % | pgTAP |
| 6.3 | Alerts: expiry ≤ 60 maalmood, stock-out, usage maqan (facility aan maanta gelin); min level = hadhow | pgTAP |
| 6.4 | Next.js: tabs — Dashboard (Realtime), Stock, Transfers, Usage, Reports + Admin: Locations, Items, Users, Month closing, Audit log | manual |
| 6.5 | Mobile (PWA): Stock (store-kiisa) + alerts | manual telefoon |

### Weji 7 — Reports + Month closing (High · ~6 maalmood)
| # | Task | Validate |
|---|---|---|
| 7.1 | `app.report_r1(period, dcc_id)` (ledger aggregation by movement + period) | **golden test** pgTAP: xog tijaabo → tirooyinka la filayo |
| 7.2 | R2 Region Summary, R3 Distribution matrix, R4 Logistics | golden tests |
| 7.3 | Excel export: Next.js Route Handler + `exceljs` — qaabka July 2026 (sheet degmo kasta + Summery + Details) | fur Excel, isbarbardhig |
| 7.4 | `report_remarks` | pgTAP |
| 7.5 | `rpc_period_close` / `rpc_period_reopen` (Admin): checklist (usage maqan, late entries) → CLOSED; reopen = sabab + audit | pgTAP (bil xiran → `PERIOD_CLOSED`) |
| 7.6 | Next.js: Reports (filter bil/degmo, download Excel), Month closing screen | manual |

### Weji 8 — Polish (Medium · ~3 maalmood)
| # | Task | Validate |
|---|---|---|
| 8.1 | Soomaali translation dhammaystiran (`messages/so.json`) | review user-ka |
| 8.2 | Audit log viewer (Admin) | manual |
| 8.3 | (Hadhow haddii loo baahdo) `app_settings` table + Admin screen — hadda constants `app.settings()` | pgTAP |
| 8.4 | Performance: indexes (ledger: location_id, batch_id, period, movement); RLS functions `STABLE` + `(select …)` wrap | `EXPLAIN ANALYZE` · Supabase advisors |

### Weji 9 — UAT, Opening balance, Deploy (Medium · ~4 maalmood + tijaabo)
| # | Task | Validate |
|---|---|---|
| 9.1 | UAT: 1 DCC + 2 HF ku tijaabi 1–2 toddobaad; report-ka la barbar dhig buugaagta | user sign-off |
| 9.2 | Opening balance import (Excel → `OPENING` transactions, `rpc_opening_import`) — marka tijaabadu dhammaato | SUM = Excel balance |
| 9.3 | Deploy: Supabase production project (ama self-hosted), `supabase db push`, Next.js (Vercel / Node + HTTPS), secrets, backups (PITR / daily `pg_dump`) + restore test | restore test |
| 9.4 | PWA install guide (Android Chrome → Add to Home screen) HF-yada | install on device |

**Wadarta qiyaasta:** ~45 maalmood shaqo (≈ 9 toddobaad, 1 developer) + UAT. Hal codebase (Flutter la'aan) → shaqo yar.

---

## 5. Dependencies (kala horreynta)

```
W0 → W1 → W2 → W3 ⭐ → W4 → W5 → W6
                         └────→ W7 (waxay u baahan tahay W4 + W5)
WF (frontend mock) ✅ hadda → W0 … W9: screen kasta mock → Supabase RPC
W8 waxay socon kartaa W6/W7 kadib · W9 ugu dambeyn
```
- W3 (stock engine, plpgsql) waa aasaaska — W4, W5, W7 oo dhan isaga ayay ku tiirsan yihiin.
- Weji kasta: SQL/RPC + pgTAP **marka hore** → kadib Next.js screen-ka (mock → data dhab ah).

---

## 6. Risks

| Risk | Heer | Mitigation |
|---|---|---|
| Stock khalad (concurrency, laba qof isku mar) | **HIGH** | Hal engine (`app.stock_post`); `FOR UPDATE` sorted locks; CHECK ≥ 0; concurrency script; nightly invariant (pg_cron) |
| RLS khalad → user wuxuu arkaa xog aan kiisa ahayn | **HIGH** | RLS ON table kasta (Supabase advisor); pgTAP RLS tests role kasta; qorid = RPC kaliya; service_role marna client kuma jiro |
| Internet la'aan HF-yada (app-ku online kaliya) | **HIGH** | ✅ **draft local + auto-retry + idempotency key + DCC late entry** (W5). Offline-sync buuxa = hadhow |
| Logic plpgsql adag in la tijaabiyo / la debug gareeyo | MEDIUM | RPC yaryar; logic guud `app.*` functions; pgTAP weji kasta; `legacy/backend/tests` = liiska kiisaska |
| Accessory stock la'aan → usage la diido | MEDIUM | ✅ **vaccine = adag, accessories = jilicsan** — shortfall + alert DCC |
| "Maanta kaliya" + saacadda | MEDIUM | `app.today()` (Africa/Mogadishu) DB-ga gudihiisa; date-ka client-ka lama aamino |
| User aan email lahayn (HF qaar) | LOW | Admin ayaa u sameeya email shaqo; reset password = Admin (W1.5) |
| Report-ka ma la jaanqaadayo Excel-ka hadda | MEDIUM | Golden tests + UAT barbardhig |
| Accessory rules si khaldan loo dejiyo | MEDIUM | Admin preview ka hor save |
| Hosting / Supabase Cloud xog dibadda ah (xog caafimaad) | MEDIUM | Go'aan Q9: Cloud (region dooro) ama self-hosted Supabase Docker |
| Opening balance khaldan marka la bilaabo | MEDIUM | Import + reconciliation report + Admin sign-off |
| Reports tables waaweyn | LOW | Server-side aggregation (SQL functions) + pagination |

---

## 7. Su'aalo weli furan (ka hor / inta lagu jiro dhismaha)

| # | Su'aal | Default (haddii jawaab la waayo) |
|---|---|---|
| Q1 ✅ | Accessory (syringe) stock ku filnayn → usage ma la diidaa? | **Maya (la go'aamiyay)** — usage waa socdaa, inta jirta ayaa la jaraa, dhimanka = shortfall + alert DCC |
| Q2 | Lot-ka transfer: FEFO toos ah mise user-ka ayaa dooranaya? | FEFO waa la soo jeediyaa, user wuu beddeli karaa |
| Q3 | Receive DAMAGED → wastage toos? | Haa |
| Q4 | Facility → DCC celin (return)? | Maya |
| Q5 | Region: redistribution HF → HF degmo kale? | Maya |
| Q6 | Government hospital ma leeyahay HF-yo hoostiisa? | Maya |
| Q7 | Notifications: app-ka gudihiisa kaliya mise SMS? | App kaliya (Realtime) |
| Q8 | Password illoobay → Admin ayaa reset gareeya? | Haa |
| Q9 | Hosting: Supabase Cloud mise self-hosted (server xafiis)? · Next.js: Vercel mise server? | Dev = Supabase Cloud free; production = hadhow |
| Q10 ✅ | Stack | **Next.js (web + mobile PWA) + Supabase** — Flutter lama isticmaalo (2026-11-28) |

---

## 8. Acceptance (marka la dhammeeyo)
- [ ] Receive → Transfer → Usage → Report: tirooyinku waa sax (golden tests)
- [ ] Stock marna kama hoos dhaco 0; SUM(ledger) = balance
- [ ] Location scope + permissions (RLS): user marna ma arko xog aan kiisa ahayn — pgTAP role kasta
- [ ] Client marna toos uma qori karo tables-ka stock-ga (RPC kaliya)
- [ ] Usage: maanta kaliya, 1/maalin, edit 1× ≤ 2h, late entry calaamadeysan
- [ ] Month closing: bil xiran lama beddeli karo
- [ ] Excel export = qaabka report-ka hadda
- [ ] English + Soomaali · Desktop + telefoon (PWA, Next.js)
- [ ] Backup + restore la tijaabiyay
