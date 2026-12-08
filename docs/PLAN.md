# Vaccine (Antigen) Management System — Plan

Gobolka Banadir · Next.js (web + mobile PWA) · Supabase · English + Soomaali

> **2026-11-28 — stack waa la beddelay:** Flutter + FastAPI + MySQL → **Next.js (hal codebase: web + mobile PWA) + Supabase (Postgres)**. Code-kii hore (`vaccine-ms/`: `backend/` + Flutter `app/`) waa tixraac kaliya — lama taabanayo. Mashruuca cusub = folder-kan (`vaccine-nextjs/`).

## 1. Go'aannada la gaaray

| Mawduuc | Go'aan |
|---|---|
| Nooca app | Online web app + database, login leh |
| Baaxadda | Hal gobol (Banadir) → DCC (degmooyin) → HF (Health Facilities). Hadhow gobollo kale waa lagu dari karaa |
| Receive (dibadda ka yimid) | **Region kaliya** |
| Transfer | **Region → DCC / Government hospital**, **DCC → HF / Private hospital**, kor→hoos · **Request → Approve → Dispatch → Confirm** (DCC → HF: request khasab; request la'aan = Region/Admin oo kaliya, sabab la'aan; in transit ilaa confirm; farqi → discrepancy) — faahfaahin: DATABASE.md §2a |
| Usage (isticmaal) | **HF kaliya** |
| Luqad | English + Soomaali (badhan lagu beddelo) |
| Features dheeraad ah | Wastage, Alerts, Reports + Excel export |
| Hosting | Weli lama go'aamin — Supabase Cloud ama Supabase self-hosted (server idinka idiinka gaar ah); Next.js: Vercel ama Node server |

## 2. Doorka isticmaalayaasha (Roles)

| Role | Wuxuu arkaa | Wuxuu sameyn karaa |
|---|---|---|
| **Admin (Region)** | Wax walba | Items, Stores, Users maamul + wax kasta oo Region Store sameyn karo |
| **Region Store** | Dhammaan stores-ka gobolka | Receive (dibadda), Transfer → DCC, Wastage (bakhaarkiisa) |
| **DCC** | Bakhaarkiisa + HF-yada hoostiisa | Transfer → HF-yadiisa, Wastage (bakhaarkiisa) |
| **HF** | Bakhaarkiisa kaliya | Usage (hal mar maalintii: total, wastage, good doses), Wastage |

## 3. Xogta (Data model) — ka soo jeeda Excel-kaaga

- **Item** — Admin-ka ayaa geliya. `id, name, parentItemId` (Diluent → Antigen), `type` (**Antigen / Diluent / Accessory**), `unit` (Doses / KTN), `base` (doses per vial ama pack size: BCG=20, Measles=10, Syringe=100)
  - Usage-ka item kasta (Antigen, Diluent, Accessory) gacanta ayaa lagu qoraa; waxba si toos ah looma jaro
- **Location (Place)** — `id, name, parentId, level` (REGION / DCC / HF). Tusaale: Banadir Region → Hodan DCC → Hodan Health Center, Welcare Hospital
- **Store** — `id, locationId (UNIQUE), name` — place kasta **hal store** ayuu leeyahay; stock-ga store-ka ayuu ku xiran yahay
- **User** — `name, email, password, phone (xiriir), role, locationId` — user-ku wuxuu ku xiran yahay **place**, ma aha store; hal place **users badan** ayuu yeelan karaa
- **Batch** — `itemId, lotNumber, expiryDate`
- **Stock Ledger** (qalbiga nidaamka) — dhaqdhaqaaq kasta waa saf: `date, storeId, itemId, batchId, quantity (+/-), type, status, userId, referenceId`
  - `type`: RECEIVE, TRANSFER_OUT, TRANSFER_IN, USAGE, WASTAGE, ADJUSTMENT
  - **Stock-ga hadda = wadarta ledger-ka** (store × item × batch) → marna isma khaldo
- **Receive** — Region: ka yimid (Federal / UNICEF / …), date, safaf (item, qty, lot, expiry, status Good/Damaged)
- **Transfer** — from store, to store, date, safaf (item, batch, qty). Hal transfer = TRANSFER_OUT + TRANSFER_IN
- **Usage** (HF/Hospital ayaa geliya, **hal mar maalintii**) — date, item, batch, **total doses, wastage doses, good doses**
- **Wastage** — item, batch, qty, sabab (Expired, Broken, Heat/VVM, Opened-vial discard, Lost)

### Xeerarka (rules)
- Lama diri karo / lama isticmaali karo wax ka badan stock-ga jira
- Transfer: Region → DCC-yadiisa kaliya; DCC → HF-yadiisa kaliya
- Batch-ka dhici doona marka hore (FEFO) ayaa la soo jeedinayaa
- Diluent-ka waxaa lala socdaa vaccine-kiisa (parent item)

## 4. Bogagga (Pages)

**6 tab oo kaliya** (Login kadib). Tabs-kii yaryaraa waxay noqdeen qaybo (sub-tabs) gudaha tab weyn:

| # | Tab | Gudaha | Cidda |
|---|---|---|---|
| 1 | **Dashboard** | stock-ga hadda, in transit, requests sugaya, **alerts** (stock yar, expiry dhow, shortfall, discrepancy, usage maqan) | dhammaan |
| 2 | **Stock** | **"Where is it"**: Region → DCC → HF tree, item kasta meel kasta inta ku jirta + in transit; lot/expiry; taariikhda (ledger); badhanka **Wastage** (lot expired/VVM/broken ee bakhaarka) | dhammaan (scope-kiisa) — **Admin: wax kasta** |
| 3 | **Transfers** | Receive (Region) · Requests · Send (caadi / monthly distribution / redistribution) · Incoming + Confirm · Discrepancies | Region, DCC, HF/Hospital (inta uu xaq u leeyahay) |
| 4 | **Usage** | maalinle: total, **wastage (sabab ahaan)**, good — isla foomka · DCC: late entry | HF/Hospital, DCC (late entry) |
| 5 | **Reports** | R1–R4 + Excel | dhammaan |
| 6 | **Locations** | Region → DCC → HF / hospital (goob kasta = bakhaar) | Admin |
| 7 | **Items** | items, base/pack unit, pack size | Admin |
| 8 | **Users** | users, roles, permissions (GRANT/DENY) | Admin |
| 9 | **Month closing** | xir / fur bisha | Admin |
| 10 | **Audit log** | cidda wax beddeshay | Admin |

Settings tab ma jiro — qaybihiisii waxay noqdeen tabs gooni ah oo bannaanka ku jira (Admin oo kaliya).
Tabs-ka role kasta: **Admin 10** · **Region 4** (Dashboard, Stock, Transfers, Reports) · **DCC 5** · **HF/Hospital 5**.

## 5. Tiknoolajiyada (Tech stack)

**Frontend = Next.js (hal codebase) · Backend = Supabase.** Desktop iyo telefoon (PWA, "Add to Home screen") waa isku app → xogta telefoonka laga geliyo isla markiiba desktop-ka ayaa laga arkaa (iyo lidkeeda).

```
 Next.js PWA (telefoon) ─┐
                         ├── @supabase/ssr ──►  Supabase: Auth · PostgREST/RPC · Realtime · pg_cron
 Next.js (desktop)      ─┘                       └──►  PostgreSQL (RLS + plpgsql functions)
```

- **Supabase** — backend-ka oo dhan
  - **PostgreSQL** — tables, RLS, **xeerarka ganacsiga = plpgsql functions** (RPC): `rpc_receive`, `rpc_dispatch`, `rpc_confirm`, `rpc_usage`, … → dhammaan waxay wacaan `app.stock_post()` (hal transaction, `SELECT … FOR UPDATE`, ledger + balance, period OPEN)
  - **Client toos uma qoro tables-ka stock-ga** — RLS waxay siisaa `SELECT` kaliya; qorid = RPC. Sidaas UI iyo xeerarku waa kala go'an yihiin — client kasta oo mustaqbalka imaada isku xeer ayuu marayaa
  - **Location scope = RLS**: HF → store-kiisa kaliya, DCC → kiisa + HF-yadiisa, Region/Admin → wax walba (`app.scope_ids()`, recursive CTE)
  - **Permissions**: `app.has_perm('code')` (role ∪ GRANT − DENY) — RPC kasta iyo RLS policy-yada ayaa isticmaala
  - **Auth**: Supabase Auth, login = **email + password**; sign-up public = dami; **users-ka Admin ayaa sameeya** (Next.js server action + service_role key, server kaliya)
  - **Realtime**: `stock_transactions` → dashboard-ku is-cusbooneysiiya; alerts = views (`v_alerts`), table notifications ma jiro
  - **pg_cron**: invariant check habeen kasta, 3-maalmood transit reminder
  - Migrations: `supabase/migrations/*.sql` (Supabase CLI) · tests: **pgTAP** (`supabase test db`)
- **Next.js** (App Router, TypeScript) — web: dashboard, stock, transfers, reports, admin (locations, items, users, month closing, audit)
  - `@supabase/ssr` (cookies session), Tailwind + shadcn/ui, `next-intl` (English / Soomaali)
  - **Excel export**: Route Handler (server) + `exceljs` → file download
  - Tests: Vitest (units) + Playwright (E2E)
- **Mobile = PWA** (isla Next.js-ka) — HF/Hospital: usage maalinle, incoming/confirm, stock; layout mobile-first (bottom nav), installable (manifest + service worker), usage draft = IndexedDB + auto-retry marka internet-ku soo laabto
- **Deploy**: Supabase Cloud (ama Supabase self-hosted Docker) + Next.js (Vercel ama Node/Docker server); **backup** maalinle (Supabase backups / `pg_dump` cron)

```
vaccine-ms/
├── supabase/       migrations/ (SQL: tables, enums, RLS, functions), seed.sql, tests/ (pgTAP), config.toml
├── web/            Next.js (app/, components/, lib/supabase/, messages/en.json + so.json)
└── docs/
```

## 6. Wejiyada shaqada (Phases)

| Weji | Waxa la dhisayo |
|---|---|
| **1** | Supabase project + schema (migrations, RLS), Supabase Auth login + roles, Admin: Locations / Stores / Users / Items (xogta Excel-kaaga seed ahaan), Next.js project (web + PWA) + login |
| **2** | Receive, Transfer, Stock ledger, bogga Stock |
| **3** | Usage maalinle ah (HF/Hospital), item kasta gacanta, Wastage |
| **4** | Dashboard, Alerts |
| **5** | Reports + Excel export, luqadda Soomaali oo dhammaystiran |
| **6** | Tijaabo (test), xog demo ah, deploy marka hosting la go'aamiyo |

## 7. Jawaabaha su'aalaha

| Su'aal | Jawaab |
|---|---|
| Carruurta / Age groups | **Looma baahna** (waa laga saaray) |
| Usage | **HF/Hospital** ayaa geliya, **hal mar maalintii**: total, wastage, good doses |
| Min level | Hadhow ayaa la go'aamin doonaa (Alerts-ka stock-yaraanta waa la daahin karaa) |
| Items / Antigens | **Admin** ayaa geliya; type: **Antigen, Diluent, Accessory** |
| Users | **Admin** ayaa sameeya (sign-up ma jiro) |
| Platform | **Next.js** (web + mobile PWA) → **Supabase** (PostgreSQL) — go'aan 2026-11-28 |
| Hosting | Weli lama go'aamin; Supabase Cloud + Vercel, ama Supabase self-hosted (Docker) + Node server |

## 8. Reports-ka (ka soo jeeda "July 2026 All District Stock Balance Report")

Dhammaan waxaa si toos ah looga xisaabiyaa `stock_ledger` — qof gacan kuma xisaabinayo.

### R1. District (DCC) Monthly Stock Report — bil kasta, DCC kasta (sida sheet-ka "Hodon")
| Column | Xisaab |
|---|---|
| Vaccine | item |
| Start balance | closing-kii bishii hore (toos) |
| Received | transfers Region → DCC bishaas |
| Sub total | Start + Received |
| Used (monthly) | wadarta usage-ka HF-yada DCC-gaas |
| Wastage VVM / Exp / Broken | wastage bishaas (sabab ahaan) |
| Balance (closing) | Sub total − Used − Wastage |
| DCC balance | stock-ga store-ka DCC |
| All HF balance | wadarta stock-ga HF-yada |
| Doses/vial · Vials | base · doses ÷ base |
| Remark | qoraal |

### R2. Region Summary — wadarta dhammaan DCC-yada (sida "Summery") + stock-ga Region store-ka
### R3. Distribution matrix — DCC × item, inta la qaybiyay bishaas (sida "Details")
### R4. EPI Logistics — syringes, safety boxes, child passport, register, tally sheet: lot, expiry, start, received, used, closing, **physical count**, remark

## 9. Waxa report-ka laga helay ee plan-ka ka maqnaa

1. **Items-ka dhabta ah**: BCG, BCG Diluent, IPV (5 doses), bOPV, Droppers, Penta, Measles, Measles Diluent, PCV-13, Rota, TD + logistics (0.05ml, 0.5ml, 5ml syringes, safety boxes, child passport, register, tally sheet)
2. **Locations** ✅: Region → DCC (19 degmo) → **HF & Hospitals** (isku heer). `level`: REGION / DCC / FACILITY, `facility_type`: HF / HOSPITAL. `ownership`: GOVERNMENT / PRIVATE. **Government hospitals → Region toos**; **Private hospitals → DCC**; HF → DCC
3. **Physical count** ✅: hadda looma baahna. Tirintu waxay dhacdaa marka alaabta la keeno (quantity-ga transfer-ka = inta la tiriyay). Start balance-ku si toos ah ayuu u yimaadaa → khaladka "start-ka bisha" ee buugaagta wuu baaba'ayaa
4. **Wastage categories**: VVM, Expired, Broken (closed vial) — gooni uga ah opened-vial wastage
5. **Month closing**: bisha marka la xiro lama beddeli karo; Start balance = closing-kii hore
6. **Accessories** ✅ **gacanta ayaa lagu qoraa** usage form-ka, sida antigen-ka (2026-11-29: supply rules / auto-deduct waa la saaray)
7. **Remark** saf kasta
8. **Opening balance import** ✅: hadda maaha — marka app-ka la dhiso oo la tijaabiyo ayaa dib loogu darayaa
