# Database Design v2 — Vaccine Management System (PostgreSQL · Supabase)

> **v2 (2026-11-28): review kadib.** 27 table → **16 table**. Wax kasta oo la xisaabin karo (derived) table/column gooni ah looma sameeyo. Nuqulkii hore: [archive/DATABASE_v1.md](archive/DATABASE_v1.md).

---

## 0. Review — waxa la hayay, la isku daray, la iska reebay

| v1 | Go'aan | Sabab |
|---|---|---|
| `locations` + `stores` | **Isku dar → `locations`** | Place kasta = hal store had iyo jeer (1:1). `store_id` meel kasta → `location_id`. Join + trigger "auto-create store" waa la iska reebay |
| `roles`, `permissions`, `role_permissions`, `user_permissions` | **Iska reeb (4 table)** → `profiles.role` (enum) | Waxa jira 4 door oo go'an; role cusub looma baahna. Awoodda qofku waxay ka timaadaa doorkiisa oo kaliya = SQL function `app.role_perms()` (migration 0008 ayaa ka saartay `permission_overrides`). |
| `units` | **Iska reeb** → `items.base_unit`, `items.pack_unit` (enum) | 5 qiime oo kaliya (dose, pcs / vial, box, pcs); Admin ma abuuro unit cusub |
| `usage_details` | **Hay, yaree → `usage_lines`** | Kaliya waxa facility-gu geliyo (good + 4 wastage) **item kasta** (ma aha lot). `doses_total`, `doses_wasted`, `vials_opened` = la xisaabiyo. Lot-ka = FEFO, ledger-ka ayuu ku qoran yahay |
| `accessory_shortfalls` | **Iska reeb** → `stock_transactions.meta` (jsonb) | Shortfall waa macluumaad usage-ka la socda; alert-ku waa query |
| `distributions` + `distribution_lines` | **Iska reeb (2 table)** → `stock_transactions.batch_ref` | Monthly distribution = N transfer oo isku `batch_ref` (uuid). Draft-ka matrix-ka = browser-ka |
| `notifications` | **Iska reeb** → views | Alert kasta waa la xisaabin karaa: in transit > 3 maalmood, discrepancy PENDING, request PENDING, shortfall, expiry, stock-out, usage maqan. Realtime = `stock_transactions` |
| `app_settings` | **Iska reeb (hadda)** → constants `app.settings()` | 2 qiime oo kaliya (edit 120 daqiiqo, expiry 60 maalmood) |
| `transfer_discrepancies` | **Hay, yaree** | `sent/received/difference` waa laga saaray — line-ka ayaa haya |
| `stock_transactions` | **Hay, yaree** | Waa laga saaray: `no_request_reason`, `initiated_by_location_id`, `entered_by_location_id`, `edited_at`, `distribution_id` (→ `batch_ref`). Cidda/xarunta = `created_by` → profile |
| `stock_transaction_lines` | **Hay, yaree** | `received_vials` waa laga saaray (= received_quantity ÷ pack_size) |
| `stock_ledger`, `stock_balance`, `batches`, `items`, `stock_requests` (+lines), `periods`, `report_remarks`, `audit_log`, `profiles` | **Hay** | Muhiim — ledger = run, balance = lock + akhris degdeg ah |

**Khaladaad v1 lagu saxay:**
- C.3 tallaabada 4 ("mid ku filnayn → waa la diidaa oo dhan") waxay ka hor imaanaysay xeerka **accessories = jilicsan**. v2: vaccine = adag, accessories = jilicsan (shortfall).
- `stock_ledger.period` iyo `tran_date` labadaba waa la gelinayay gacan → v2: `period` = generated column.
- Su'aalaha furan (§6) default ayaa loo dejiyay si dhismuhu u socdo.

---

## 1. Xeerarka guud

| Mawduuc | Xeer |
|---|---|
| Unit | Stock-ga oo dhan = **base unit** (doses / pcs). User-ku vials ayuu qoraa Receive / Transfer / Redistribution → `vials × pack_size` |
| Schema | `public` = tables · `app` = functions (scope, perms, stock engine, views) · `supabase/migrations/*.sql` |
| IDs | `bigint generated always as identity` · users = `uuid` (`auth.users`) · waqti = `timestamptz` |
| Qorid | Client **toos uma qoro** tables-ka. RLS = `SELECT` kaliya. Qorid kasta = RPC (`SECURITY DEFINER`) → `app.stock_post()` |
| Akhris | RLS: `location_id IN (select app.scope_ids())` — place-kiisa + kuwa ka hooseeya |
| Lock | `SELECT … FOR UPDATE` on `stock_balance` (ORDER BY location_id, batch_id) |
| Taariikh | `app.today()` = `(now() at time zone 'Africa/Mogadishu')::date` |
| Tirtirid | Marna ma jirto. Cancel = status `CANCELLED` + reversal ledger |

---

## 2. Tables (16)

### Master data (Admin)

#### 1. `locations` — goob = bakhaar
| Column | Type | Xeer |
|---|---|---|
| id | bigint PK | |
| name | text | |
| parent_id | bigint FK NULL → locations | REGION = NULL |
| level | enum `REGION · DCC · FACILITY` | |
| facility_type | enum `HF · HOSPITAL` NULL | FACILITY kaliya |
| ownership | enum `GOVERNMENT · PRIVATE` NULL | HOSPITAL kaliya |
| is_active | boolean | |

CHECK/trigger: DCC → Region · HF → DCC · Gov hospital → Region · Private hospital → DCC.

#### 2. `profiles` — user (Supabase Auth + xogta app-ka)
| Column | Type | Xeer |
|---|---|---|
| id | uuid PK FK → auth.users | |
| email | text UNIQUE (lowercase) | **login = email + password** (= `auth.users.email`) |
| full_name | text | |
| phone | text NULL | xiriir kaliya (login ma aha) |
| role | enum `ADMIN · REGION · DCC · FACILITY` | level-ka place-ka la jaanqaad |
| location_id | bigint FK → locations | |
| is_active | boolean | false → RLS waxba + auth ban |

`app.has_perm(code)` = `app.role_perms(role)` oo kaliya (qof gaar ah looma beddelo).

**Login (email):** Supabase Auth email + password. Public sign-up = dami; Admin ayaa sameeya user-ka (server action, service_role: `auth.admin.createUser({ email, password, email_confirm: true })`) + `profiles` row. Email beddel = `auth.users.email` iyo `profiles.email` isla mar. Password illoobay = Admin reset.

#### 3. `items`
| Column | Type | Xeer |
|---|---|---|
| id | bigint PK | |
| name | text UNIQUE | |
| type | enum `ANTIGEN · DILUENT · ACCESSORY` | |
| parent_id | bigint FK NULL → items | DILUENT → antigen (khasab) |
| base_unit | enum `dose · pcs` | |
| pack_unit | enum `vial · box · pcs` | |
| pack_size | int CHECK ≥ 1 | BCG 20 · Penta 10 · syringe box 100 |
| sort_order | int | report-ka |
| is_active | boolean | |

#### 4. ~~`item_accessory_rules`~~ — waa la tuuray (migration `20261129000007`)
Supply rules ma jiraan. Item ma jiro mid kale si toos ah u raaca. Diluent iyo agabka (syringe, dropper …) gacanta ayaa lagu qoraa usage form-ka, sida antigen-ka.

#### 5. `batches` — lot
| Column | Type | Xeer |
|---|---|---|
| id | bigint PK | |
| item_id | bigint FK → items | |
| lot | text | UNIQUE (item_id, lot) |
| expiry | date | |

### Dhaqdhaqaaqa

#### 6. `stock_requests` + 7. `stock_request_lines`
| `stock_requests` | Type | Xeer |
|---|---|---|
| id | bigint PK | |
| from_location_id | bigint FK | child-ka codsanaya |
| to_location_id | bigint FK | parent-ka tooska ah |
| status | enum `PENDING · APPROVED · PARTIAL · REJECTED · DISPATCHED` | |
| note | text NULL | sabab / reject reason |
| requested_by · decided_by | uuid FK → profiles | |
| requested_at · decided_at | timestamptz | |

| `stock_request_lines` | Type | Xeer |
|---|---|---|
| request_id · item_id | FK | PK (labadaba) |
| requested_vials | int > 0 | |
| approved_vials | int NULL | ≤ requested |

#### 8. `stock_transactions` — dokument kasta
| Column | Type | Xeer |
|---|---|---|
| id | bigint PK | |
| ref | text UNIQUE | `TR-2611-0142` (sequence) |
| type | enum `RECEIVE · TRANSFER · REDISTRIBUTION · USAGE · WASTAGE · OPENING · ADJUSTMENT` | |
| status | enum `POSTED · DISPATCHED · RECEIVED · RECEIVED_WITH_DIFF · CANCELLED` | transfer/redist: DISPATCHED → RECEIVED |
| tran_date | date | server (`app.today()`); late entry = taariikh hore |
| from_location_id | bigint FK NULL | TRANSFER/REDIST/USAGE/WASTAGE |
| to_location_id | bigint FK NULL | RECEIVE/TRANSFER/REDIST |
| request_id | bigint FK NULL | DCC → facility: khasab |
| batch_ref | uuid NULL | monthly distribution (isku koox) |
| source · reference_no | text NULL | RECEIVE: UNICEF, waybill |
| is_late_entry | boolean DEFAULT false | USAGE by DCC |
| edit_count | smallint DEFAULT 0 | USAGE ≤ 1 |
| meta | jsonb DEFAULT `{}` | USAGE: `{"shortfalls":[{"item_id":…, "qty":12}]}` |
| remark | text NULL | |
| received_by · received_at · dispatched_at | | confirm |
| created_by | uuid FK → profiles | |
| created_at | timestamptz | |

UNIQUE partial: `(from_location_id, tran_date) WHERE type = 'USAGE' AND status <> 'CANCELLED'` → hal usage maalintii.

#### 9. `stock_transaction_lines`
| Column | Type | Xeer |
|---|---|---|
| id | bigint PK | |
| transaction_id | bigint FK | |
| batch_id | bigint FK | |
| vials | int NULL | user ayaa qoray (receive/transfer/redist) |
| quantity | int > 0 | doses/pcs (= vials × pack_size, ama wastage doses) |
| received_quantity | int NULL | confirm (≤ quantity) |
| condition | enum `GOOD · DAMAGED` NULL | RECEIVE |
| wastage_reason | enum `VVM · EXPIRED · BROKEN` NULL | WASTAGE |

#### 10. `usage_lines` — waxa facility-gu geliyo (antigen kasta)
| Column | Type | Xeer |
|---|---|---|
| transaction_id · item_id | FK | PK (labadaba) |
| good | int ≥ 0 | dose la siiyay |
| waste_open_vial | int ≥ 0 | |
| waste_vvm · waste_expired · waste_broken | int ≥ 0 | item kasta (antigen, diluent, agab); waste_open_vial = antigen kaliya |

La xisaabiyo (lama kaydiyo): total = good + 4-ta wastage · vials_opened = ⌈(good + waste_open_vial) ÷ pack_size⌉ · lot = FEFO.

#### 11. `transfer_discrepancies`
| Column | Type | Xeer |
|---|---|---|
| line_id | bigint PK FK → stock_transaction_lines | farqi = quantity − received_quantity |
| reason | enum `MISSING · DAMAGED · WRONG_ITEM · OTHER` | kan helaya |
| resolution | enum `PENDING · RETURNED · FOUND · LOST` | parent / Admin |
| resolved_by · resolved_at · note | | |

### Buugga stock-ga

#### 12. `stock_ledger` — run (lama beddelo, lama tirtiro)
| Column | Type | Xeer |
|---|---|---|
| id | bigint PK | |
| transaction_id | bigint FK | |
| location_id | bigint FK | |
| batch_id | bigint FK | |
| qty | int ≠ 0 | + gal · − bax |
| movement | enum `OPENING · RECEIVED · TRANSFER_IN · TRANSFER_OUT · REDIST_IN · REDIST_OUT · USED · OPEN_VIAL_WASTE · WASTAGE · ADJUSTMENT` | column-ka report-ka |
| tran_date | date | |
| period | text GENERATED (`to_char(tran_date,'YYYY-MM')`) | index |

Index: (location_id, batch_id) · (period, movement) · (transaction_id).

#### 13. `stock_balance` — stock-ga hadda (cache + lock)
| Column | Type | Xeer |
|---|---|---|
| location_id · batch_id | PK | |
| qty | int CHECK ≥ 0 | isla transaction-ka ledger |

Invariant (pg_cron habeen kasta): `SUM(ledger.qty) = balance.qty` (location × batch).

### Maamul

#### 14. `periods`
| period (text PK `2026-11`) | status enum `OPEN · CLOSED` | closed_by · closed_at |
|---|---|---|

Bil CLOSED → `app.stock_post()` wuu diidaa (`PERIOD_CLOSED`).

#### 15. `report_remarks`
| location_id · item_id · period | PK | remark text |
|---|---|---|

#### 16. `audit_log`
| id · at · user_id · action · table_name · record_id · old jsonb · new jsonb |
|---|

Generic trigger: cancel, edit, user/role, period close/reopen, discrepancy resolve.

---

## 3. Views (table ma aha)

| View / function | Waxa uu bixiyo |
|---|---|
| `v_stock` | location × item × batch: doses, vials, expiry |
| `v_in_transit` | lines-ka transactions DISPATCHED (stock ku jira jidka) |
| `v_alerts(location)` | expiry ≤ 60 · stock-out · in transit > 3 maalmood · discrepancy PENDING · request PENDING · shortfall · usage maqan maanta |
| `app.where_is(item)` | tree: Region → DCC → facility + in transit |
| `app.report_r1(period, dcc)` … `r4` | reports (ledger aggregation) |

---

## 4. Sida ay u shaqeeyaan (ledger)

| Ficil | Ledger |
|---|---|
| Receive (Region) | Region **+** RECEIVED · DAMAGED → isla markiiba **−** WASTAGE |
| Dispatch transfer | kan diray **−** TRANSFER_OUT (status DISPATCHED = in transit) |
| Confirm | kan helaya **+ received_quantity** TRANSFER_IN · farqi → `transfer_discrepancies` |
| Discrepancy RETURNED / FOUND | kan diray **+** ADJUSTMENT / kan helaya **+** TRANSFER_IN · LOST = ledger ma jiro (report: lumis jidka) |
| Redistribution | child A **−** REDIST_OUT · child B **+** REDIST_IN (confirm kadib) |
| Usage (facility) | item kasta oo la qoray: **−good** USED · **−open_vial** OPEN_VIAL_WASTE (antigen kaliya) · **−vvm/exp/broken** WASTAGE · stock ku filnayn → error (adag) |
| Wastage (DCC/Region) | **−** WASTAGE |
| Edit / cancel | reversal (+/−) + repost · audit_log |

Tusaale usage: BCG good 52, open vial 8 → vials 3 → ledger −52 USED, −8 OPEN_VIAL_WASTE · BCG Diluent −60 (3 vial) · syringe 0.05ml −52 · syringe 5ml −3.

---

## 5. R1 report (ledger → columns)

| Column | Xisaab |
|---|---|
| Start | SUM(qty) ka hor bisha (DCC + facilities) |
| Received | TRANSFER_IN ka yimid Region (DCC store) |
| Redist in / out | REDIST_IN / REDIST_OUT u dhexeeya DCC-yada |
| Used | USED (facilities) |
| Wastage | OPEN_VIAL_WASTE + WASTAGE (VVM · Expired · Broken) |
| Balance | Start + Received + Redist in − Redist out − Used − Wastage |
| DCC balance · All HF balance | `stock_balance` |

Government hospital = saf gooni ah sida degmo. Private hospital = gudaha DCC-giisa.

---

## 6. Su'aalihii furnaa — default (beddel haddii aad rabto)

| # | Su'aal | Default v2 |
|---|---|---|
| 1 | "Used" = good mise total? | **Used = good**; opened vial → column Wastage |
| 4 | Droppers | 1 dropper / vial bOPV (rule) |
| 5 | Safety box | **Toos looma jaro** — gacan (wastage/adjustment) |
| 6 | Passport, register, tally sheet | Items ACCESSORY; receive + transfer kaliya, usage toos ma aha |
| 7 | Lot-ka transfer | FEFO la soo jeediyaa, user wuu beddeli karaa ✅ |
| 9 | Receive DAMAGED | Toos → WASTAGE ✅ |
| 10 | Facility → DCC celin | Maya (hadda) |
