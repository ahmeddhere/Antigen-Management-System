# Database Design — Vaccine Management System (PostgreSQL · Supabase)

Dhammaan tirooyinka stock-ga waxaa lagu kaydiyaa **base unit**-ka item-ka (doses, pcs). Packs (vials, box) = base ÷ pack_size — report-ka ayaa labadaba muujiya. Items-ka iyo units-ka **Admin ayaa geliya**.

### Supabase / Postgres xeerarka guud (2026-11-28 — MySQL → Supabase)
| Mawduuc | Xeer |
|---|---|
| Schema | `public` (tables) · `app` (helper functions: scope, permissions, stock engine) · migrations = `supabase/migrations/*.sql` |
| Types | `ENUM(...)` hoose = Postgres `CREATE TYPE … AS ENUM` · `INT PK` = `bigint generated always as identity` · `DATETIME` = `timestamptz` · `TINYINT` = `smallint` · `VARCHAR(n)` = `text` + CHECK haddii loo baahdo |
| Users | `auth.users` (Supabase Auth) + `public.profiles` (§3). Meel kasta oo qorta `FK → users.id` = `uuid FK → profiles.id` |
| Qorid | **Client (Next.js) toos uma qoro tables-ka stock-ga.** RLS: `SELECT` kaliya. Qorid kasta = RPC function (`SECURITY DEFINER`) → `app.stock_post()` |
| Akhris | RLS policy: `store_id IN (SELECT app.scope_store_ids())` — user-ku wuxuu arkaa place-kiisa + kuwa ka hooseeya |
| Lock | `SELECT … FOR UPDATE` on `stock_balance` (sorted by store_id, batch_id) — Postgres waa taageeraa, isla sidii MySQL |
| Taariikh | `app.today()` = `(now() AT TIME ZONE 'Africa/Mogadishu')::date` — client date lama aamino |
| Jobs | `pg_cron`: invariant check (habeen kasta), transit reminder 3 maalmood |
| Realtime | `notifications` + `stock_balance` → Supabase Realtime (dashboard is-cusbooneysiiya) |

---

## A. Tables-ka aasaasiga ah (Admin ayaa maamula)

### 1. `locations` — meelaha (place)
| Column | Type | Sharaxaad |
|---|---|---|
| id | INT PK | |
| name | VARCHAR(150) | Banadir Region, Hodan DCC, SOS Hospital |
| parent_id | INT FK → locations.id | cidda ay hoos timaado |
| level | ENUM(REGION, DCC, FACILITY) | heerka |
| facility_type | ENUM(HF, HOSPITAL) NULL | FACILITY kaliya |
| ownership | ENUM(GOVERNMENT, PRIVATE) NULL | Hospital kaliya |
| is_active | BOOLEAN | la xiray mise furan |

**Xeer:**
```
Banadir Region
├── Hodan DCC
│   ├── Hodan HC              (HF)
│   └── Welcare Hospital      (HOSPITAL, PRIVATE)
├── Wadajir DCC ...
├── Banadir Hospital          (HOSPITAL, GOVERNMENT)  ← Region toos
└── Martini Hospital          (HOSPITAL, GOVERNMENT)  ← Region toos
```
- HF → had iyo jeer DCC hoostiisa
- Hospital **GOVERNMENT** → Region hoostiisa (toos)
- Hospital **PRIVATE** → DCC hoostiisa
- Admin-ka ayaa dooranaya ownership-ka marka hospital la abuurayo; parent-ka si toos ah ayaa loo xaddidaa

### 2. `stores` — bakhaarka place kasta
| Column | Type | Sharaxaad |
|---|---|---|
| id | INT PK | |
| location_id | INT FK UNIQUE → locations.id | place kasta **hal store** |
| name | VARCHAR(150) | Hodan DCC Store |

Stock-ga oo dhan wuxuu ku xiran yahay store-ka. Marka place la abuuro, store-kiisa si toos ah ayaa loo abuuraa.

### 3. `profiles` — dadka isticmaala (`auth.users` + profile)
Login-ka (phone + password, hashing, JWT, refresh) waxaa maamula **Supabase Auth** (`auth.users`). Table-kan wuxuu hayaa xogta app-ka.

| Column | Type | Sharaxaad |
|---|---|---|
| id | uuid PK FK → auth.users.id | |
| full_name | text | |
| phone | text UNIQUE | login (`auth.users.phone`) |
| email | text NULL | |
| role_id | bigint FK → roles.id | Region, DCC, Facility, Admin… |
| location_id | bigint FK → locations.id | place-ka uu ka shaqeeyo (users badan → hal place) |
| is_active | boolean | Admin ayaa xiri kara (false → RLS waxba ma siiyo + `auth.admin.updateUserById(ban)`) |

**Xeer:** role-ku waa inuu la jaanqaadaa level-ka place-ka (DCC user → DCC place). Admin kaliya ayaa abuura — Next.js server action (service_role key, server kaliya) → `auth.admin.createUser({ phone, password, phone_confirm: true })` + `profiles` row. Sign-up public waa **dami** (Supabase Auth settings).

| Role | Wuxuu arkaa | Wuxuu sameeyaa |
|---|---|---|
| ADMIN | wax walba | settings + wax walba |
| REGION | dhammaan | Receive, Transfer → DCC + Government hospitals, Wastage |
| DCC | kiisa + facilities-kiisa | Transfer → facility, Wastage |
| FACILITY | kiisa kaliya | Usage, Wastage |

### 3b. Roles + Permissions (A + B) ✅
Role-ka ayaa bixiya permissions-ka default; Admin-ku qof gaar ah wax buu ugu dari karaa / ka saari karaa.

| Table | Columns | Sharaxaad |
|---|---|---|
| `roles` | id, name, scope_level (REGION/DCC/FACILITY) | Admin ayaa abuuri kara role cusub |
| `permissions` | id, code, description | `receive.create`, `transfer.create`, `transfer.redistribute` (Region, DCC), `usage.create`, `usage.edit`, `usage.late_entry` (DCC), `wastage.create`, `transaction.cancel` (Admin), `stock.view`, `report.view`, `report.export`, `period.close`, `users.manage`, `settings.manage` |
| `role_permissions` | role_id, permission_id | default-ka role kasta |
| `user_permissions` | user_id, permission_id, effect (GRANT/DENY) | qof gaar ah: lagu daray / laga saaray |

**Hubinta:** `user_permissions` (haddii jiro) → kadib `role_permissions`. Kadib **location scope**: user-ku wuxuu taabtaa oo kaliya place-kiisa iyo meelaha ka hooseeya.

### 4a. `units` — cabbirrada (Admin ayaa geliya)
| Column | Type | Sharaxaad |
|---|---|---|
| id | INT PK | |
| name | VARCHAR(30) UNIQUE | Doses, Pcs, Vial, Ampoule, Box, Book |

### 4. `items` — alaabta (**Admin ayaa geliya dhammaan**, wax hore loo qoray ma jiro)
| Column | Type | Sharaxaad |
|---|---|---|
| id | INT PK | |
| name | VARCHAR(150) | BCG, Penta Valent, Syringe 0.5ml, Safety box |
| type | ENUM(ANTIGEN, DILUENT, ACCESSORY) | |
| parent_item_id | INT FK NULL → items.id | Diluent → Antigen-kiisa |
| base_unit_id | INT FK → units.id | unit-ka stock-ga lagu kaydiyo (Doses, Pcs) |
| pack_unit_id | INT FK → units.id | unit-ka receive/transfer lagu geliyo (Vial, Box) |
| pack_size | INT | 1 pack = imisa base unit (BCG 1 vial = 20 doses · Syringe 1 box = 100 pcs) |
| sort_order | INT | sida report-ka u kala horreeyo |
| is_active | BOOLEAN | |

Converter-ka: **packs × pack_size = base units** — si khalad xisaab loo gelin, user-ku vials ayuu qoraa, app-ka ayaa doses u beddela.

| Foom | User-ku wuxuu geliyaa | App-ka ayaa xisaabiya |
|---|---|---|
| Receive | vials | doses |
| Transfer | vials | doses |
| Redistribution | vials | doses |
| Wastage (VVM / Expired / Broken) | **doses** | — |
| Usage (maalinle) | **doses** (total, wastage, good) | vials la furay, diluent, syringes |

**Xisaabta app-ka oo dhan = DOSES.** Vials waxaa la geliyaa oo kaliya Receive / Transfer / Redistribution si aan xisaabta loo khaldin; qofka helaya wuxuu arkaa **doses** (vials waa macluumaad dheeraad ah). Usage iyo Wastage (xitaa Broken/Expired) waa doses.

### 5. `item_accessory_rules` — waxa si toos ah u raacaya antigen-ka
| Column | Type | Sharaxaad |
|---|---|---|
| id | INT PK | |
| antigen_id | INT FK → items.id | BCG |
| accessory_id | INT FK → items.id | Syringe 0.05ml, BCG Diluent, Dropper |
| quantity | DECIMAL(6,2) | 1 |
| per | ENUM(DOSE, VIAL) | per dose given ama per vial la furay |

Tusaale: BCG → 0.05ml × 1 / DOSE · 5ml × 1 / VIAL · BCG Diluent × 1 / VIAL

### 6. `batches` — lot + expiry
| Column | Type | Sharaxaad |
|---|---|---|
| id | INT PK | |
| item_id | INT FK → items.id | |
| lot_number | VARCHAR(50) | |
| expiry_date | DATE | |
| | UNIQUE(item_id, lot_number) | lot isku mid ah laba jeer lama abuuro |

Marka Region wax helo (Receive) ee lot cusub yahay, batch cusub ayaa si toos ah loo abuuraa.

---

## B. Tables-ka stock-ga (app-ka ayaa buuxiya)

### 8. `stock_transactions` — dokumentiga (hal foom)
| Column | Type | Sharaxaad |
|---|---|---|
| id | BIGINT PK | |
| type | ENUM(RECEIVE, TRANSFER, REDISTRIBUTION, USAGE, WASTAGE, OPENING, ADJUSTMENT) | |
| initiated_by_location_id | INT FK NULL → locations.id | REDISTRIBUTION: xarunta samaysay (DCC / Region) |
| tran_date | DATE | |
| from_store_id | INT FK NULL | TRANSFER, USAGE, WASTAGE |
| to_store_id | INT FK NULL | RECEIVE, TRANSFER |
| source | VARCHAR(100) NULL | RECEIVE: UNICEF / Federal |
| reference_no | VARCHAR(50) NULL | lambarka waraaqda |
| remark | TEXT NULL | |
| status | ENUM(POSTED, DISPATCHED, RECEIVED, RECEIVED_WITH_DISCREPANCY, CANCELLED) | Transfer/Redistribution: DISPATCHED → RECEIVED; kuwa kale: POSTED · CANCELLED = Admin kaliya |
| request_id | BIGINT FK NULL → stock_requests.id | transfer-ka ka dhashay request (NULL = request la'aan — Region/Admin oo kaliya; DCC transfer = khasab) |
| no_request_reason | VARCHAR NULL | ikhtiyaari (Region/Admin: looma baahna) |
| distribution_id | BIGINT FK NULL → distributions.id | monthly distribution |
| dispatched_at · received_at | DATETIME NULL | |
| received_by | INT FK NULL → users.id | qofka xaqiijiyay |
| is_late_entry | BOOLEAN | USAGE: DCC ayaa u geliyay maalin dambe |
| entered_by_location_id | INT FK NULL → locations.id | xarunta qofka geliyay (late entry) |
| edited_at | DATETIME NULL | edit-kii ugu dambeeyay |
| edit_count | TINYINT DEFAULT 0 | USAGE: ugu badnaan 1 |
| created_by | INT FK → users.id | |
| created_at | DATETIME | |

### 9. `stock_transaction_lines` — safafka foomka
| Column | Type | Sharaxaad |
|---|---|---|
| id | BIGINT PK | |
| transaction_id | BIGINT FK | |
| batch_id | INT FK | item + lot |
| vials | INT NULL | RECEIVE, TRANSFER, REDISTRIBUTION: **user-ka ayaa geliya** (vials / packs) |
| quantity | INT | **doses** (had iyo jeer +) — Receive/Transfer/Redistribution: app = packs × pack_size · Wastage: user ayaa doses geliya |
| condition | ENUM(GOOD, DAMAGED) NULL | RECEIVE |
| wastage_reason | ENUM(VVM, EXPIRED, BROKEN, OTHER) NULL | WASTAGE |

### 10. `stock_ledger` — buugga dhaqdhaqaaqa (lama tirtiro, lama beddelo)
| Column | Type | Sharaxaad |
|---|---|---|
| id | BIGINT PK | |
| transaction_id | BIGINT FK | |
| store_id | INT FK | |
| batch_id | INT FK | |
| quantity | INT | **+** gelid, **−** bixid |
| movement | ENUM(OPENING, RECEIVED, TRANSFER_IN, TRANSFER_OUT, REDIST_IN, REDIST_OUT, USED, OPEN_VIAL_WASTE, WASTAGE, ADJUSTMENT) | column-ka report-ka uu galayo |
| tran_date | DATE | |
| period | CHAR(7) | 2026-11 (report-ka degdeg) |

### 11. `stock_balance` — stock-ga hadda
| Column | Type | Sharaxaad |
|---|---|---|
| store_id | INT PK FK | |
| batch_id | INT PK FK | |
| quantity | INT CHECK ≥ 0 | |

Isla transaction-ka ledger-ka ayaa lagu cusbooneysiiyaa (`app.stock_post()`, plpgsql) → marna kama hoos dhici karo 0.

### 12. `usage_details` — usage-ka maalinlaha ah ee facility (antigen kasta)
Facility-gu (HF + Hospital) **hal mar maalintii** ayuu geliyaa (hal USAGE transaction maalin kasta; mid labaad lama oggola).

**Taariikhda usage-ka = MAANTA kaliya** (server-ka ayaa go'aamiya, Africa/Mogadishu). Shalay iyo berri lama gelin karo — user-ku taariikh ma doorto. Maalintu marka ay dhammaato, usage-kaas waa xiran yahay.

**Late entry (facility-gu wuu illaaway):** **DCC-ga** ayaa u gelinaya facility-giisa maalinta la illaaway (permission `usage.late_entry`, bisha OPEN kaliya). Waxaa lagu calaamadiyaa `is_late_entry = TRUE`, `created_by` (qofka geliyay), `entered_by_location_id` (xarunta: Hodan DCC). Report-ka iyo liiska usage-ka waxay muujinayaan calaamad "⚠ Late entry — Cali, Hodan DCC".

**Edit:** facility-gu wuu sixi karaa usage-kiisa laakiin **hal mar oo kaliya, gudaha 2 saacadood** kadib marka la geliyo (`edit_count` ≤ 1 iyo `now − created_at` ≤ 2h; labada saacadood Admin ayaa beddeli kara settings-ka). Edit kasta: ledger-ka hore waa la celiyaa (reversal) + safaf cusub, `audit_log` wuxuu qoraa old/new.
**Delete:** **Admin kaliya** (`transaction.cancel`) — tirtir dhab ah ma jiro: status = CANCELLED + reversal ledger, audit_log.

| Column | Type | Sharaxaad |
|---|---|---|
| id | BIGINT PK | |
| transaction_id | BIGINT FK | |
| batch_id | INT FK | antigen-ka + lot |
| doses_total | INT | **facility ayaa geliya** — inta dose ee la isticmaalay guud ahaan |
| doses_good | INT | **facility ayaa geliya** — inta dose ee si fiican loo siiyay |
| waste_opened_vial | INT | **wastage — isla foomka usage-ka**: vial la furay oo dhammaan waayay |
| waste_vvm | INT | wastage: VVM |
| waste_expired | INT | wastage: Expired |
| waste_broken | INT | wastage: Broken |
| doses_wasted | INT | app: wadarta 4-ta wastage |
| vials_opened | INT | app: ⌈(doses_good + waste_opened_vial) ÷ pack_size⌉ → diluent + syringe 5ml |

**Hubin:** doses_good + doses_wasted = doses_total · doses_total ≤ stock-ga batch-ka (**vaccine = adag**)

**Wastage = isla foomka usage-ka** (tab gooni ah ma jiro). VVM / Expired / Broken waa vials aan la furin → diluent iyo syringes **lagama jaro**.
DCC / Region (usage ma galiyaan): wastage-ka bakhaarkooda waxay ka galiyaan **Stock tab → lot-ka → "Wastage"** (WASTAGE transaction).

**Accessories = jilicsan:** haddii syringe/diluent stock-gu ku filnayn, usage-ka **marna lama joojiyo** — inta jirta ayaa la jaraa, dhimanka waxaa lagu qoraa `accessory_shortfalls`, DCC-gana alert ayaa loo diraa.

### 12b. `accessory_shortfalls`
| Column | Type | Sharaxaad |
|---|---|---|
| id | BIGINT PK | |
| transaction_id | BIGINT FK | usage-ka |
| store_id | INT FK | facility-ga |
| item_id | INT FK | Syringe 0.05ml |
| required | INT | 52 |
| deducted | INT | 40 |
| shortfall | INT | 12 |
| resolved_at | DATETIME NULL | marka DCC saxo |

### 14. `periods` — xiritaanka bisha
| Column | Type | Sharaxaad |
|---|---|---|
| period | CHAR(7) PK | 2026-11 |
| status | ENUM(OPEN, CLOSED) | |
| closed_by | INT FK NULL | |
| closed_at | DATETIME NULL | |

Bil CLOSED ah wax laguma dari karo, wax lagama beddeli karo. **Admin kaliya** ayaa xira (`period.close`). Kahor xiritaanka app-ku wuxuu muujiyaa liis hubin ah (facilities aan usage gelin, iwm).

### 15. `report_remarks` — Remark-ka report-ka
> **Xaaladda dhabta ah (audit 2026-11-16): LA DHISIN.** Table-kan ma leh model ama migration. `remark` waa column ku jira `stock_requests` (`models/flow.py:47`) iyo `stock_transactions` (`models/stock.py:74`). Haddii report-ku u baahdo remark gooni ah oo bil kasta, go'aami marka hore (AUDIT.md D2).

| Column | Type | Sharaxaad |
|---|---|---|
| store_id, item_id, period | PK | |
| remark | TEXT | |

### 16. `audit_log` — cidda wax beddeshay
| Column | Type | Sharaxaad |
|---|---|---|
| id, user_id, action, table_name, record_id, old_value, new_value, created_at | | login, cancel, beddel settings |

---

## C. Sida ay u wada shaqeeyaan

### 1. RECEIVE (Region)
Region: UNICEF ayaa keenay BCG Lot A123, expiry 2027-06 — user wuxuu qoraa **150 vials**
1. Converter: 150 × 20 = **3000 doses** (shaashadda ayaa muujinaysa)
2. `stock_transactions` (RECEIVE, to = Region Store, source = UNICEF)
3. `batches`: A123 haddii uusan jirin waa la abuuraa
4. `stock_transaction_lines`: A123, vials = 150, quantity = 3000, GOOD
5. `stock_ledger`: Region Store, A123, **+3000**, RECEIVED
6. `stock_balance`: Region Store / A123 = 3000

### 2. TRANSFER (Region → DCC / Government hospital, DCC → HF / Private hospital)
Xeer: store-ka diraya wuxuu u diri karaa oo kaliya **children-kiisa tooska ah** (`parent_id`).

### 2a. REQUEST → APPROVE → DISPATCH → CONFIRM ✅
Syringes **si toos ah uma raacaan** transfer-ka (diluent kaliya ayaa toos ah); DCC/Region ayaa gacanta ku qora.

```
1. REQUEST   child (HF / DCC / Gov hospital) → parent-kiisa: items + vials
2. APPROVE   parent: oggol (buuxa / qayb, tirada wuu beddeli karaa) · diid (sabab)
3. DISPATCH  parent: lot + vials → kan diray laga jaraa → IN TRANSIT
4. CONFIRM   kan helaya: line kasta "inta aan helay" → stock-giisa ayaa lagu daraa
             farqi → DISCREPANCY + alert parent & Region → go'aan
```
- **Cidda request u dirta cidda:**
  - **HF / Private hospital → DCC-giisa**
  - **DCC → Region**
  - **Government hospital → Region**
  - Request-ku had iyo jeer wuxuu aadaa parent-ka tooska ah (HF Region uma diri karo).
- **Request la'aan — Region / Admin oo kaliya:** request la'aan **iyo sabab la'aan** (tusaale **qaybinta bille ah** / monthly distribution); **confirm** weli waa loo baahan yahay.
- **DCC → HF / Private hospital: request waa KHASAB.** DCC-gu ma diri karo ilaa HF-ku request soo diro oo DCC-gu approve gareeyo. Server-ku wuu diidayaa transfer DCC ah oo `request_id` = NULL (`422 REQUEST_REQUIRED`).
- **Monthly distribution (bulk dispatch)** — Region/Admin: hal shaashad (matrix **DCC/Gov hospital × item**, sida sheet-ka "Details") → vials meel kasta → hal mar ayaa loo diraa dhammaan. Mid kasta wuxuu noqonayaa transfer gooni ah (DISPATCHED); meel kasta si gooni ah ayay u xaqiijisaa.

#### `distributions` (bulk dispatch header)
| Column | Type | Sharaxaad |
|---|---|---|
| id | BIGINT PK | |
| period | CHAR(7) | 2026-11 |
| from_store_id | INT FK → stores.id | Region store |
| status | ENUM(DRAFT, DISPATCHED) | draft waa la kaydin karaa, hadhow la diri karaa |
| created_by · dispatched_at | | |

#### `distribution_lines` (bulk dispatch cells) — *lagu daray audit 2026-11-16; wuu jiray (`models/flow.py:108`, migration 003) laakiin halkan lagama qorin*
| Column | Type | Sharaxaad |
|---|---|---|
| id | BIGINT PK | |
| distribution_id | BIGINT FK → distributions.id | index |
| to_store_id | INT FK → stores.id | DCC / Gov hospital |
| item_id | INT FK → items.id | |
| vials | INT | vials (ma aha doses) |

UNIQUE (`distribution_id`, `to_store_id`, `item_id`) — hal unug matrix-ka ah.

`stock_transactions.distribution_id` (BIGINT FK NULL) → transfers-ka distribution-kan ka dhashay.
- **In transit:** dispatch kadib stock-gu kan diray kama jiro, kan helayana kuma jiro ilaa confirm. Bogga "In transit" + report-ka dhammaadka bisha ayaa muujiya.
- **Received ≤ sent** — wax ka badan lama xaqiijin karo.
- **Reminder:** haddii 3 maalmood gudahood aan la xaqiijin → alert kan helaya + parent.
- **Redistribution** (2b) sidoo kale: dispatch → confirm (request la'aan).

#### `stock_requests`
| Column | Type | Sharaxaad |
|---|---|---|
| id | BIGINT PK | |
| requesting_store_id | INT FK → stores.id | HF / DCC / Gov hospital |
| supplying_store_id | INT FK → stores.id | parent-ka |
| status | ENUM(PENDING, APPROVED, PARTIALLY_APPROVED, REJECTED, DISPATCHED, CLOSED) | |
| requested_by · approved_by | INT FK → users.id | |
| requested_at · approved_at | DATETIME | |
| reject_reason · remark | TEXT NULL | |

#### `stock_request_lines`
| Column | Type | Sharaxaad |
|---|---|---|
| id | BIGINT PK | |
| request_id | BIGINT FK | |
| item_id | INT FK → items.id | (lot-ka parent ayaa dooranaya marka uu diro) |
| requested_vials | INT | child ayaa qora |
| approved_vials | INT NULL | parent ayaa qora (≤ / ≠ requested) |

#### `stock_transaction_lines` (columns cusub)
| Column | Type | Sharaxaad |
|---|---|---|
| received_vials | INT NULL | confirm: kan helaya ayaa qora |
| received_quantity | INT NULL | doses = received_vials × pack_size |

#### `transfer_discrepancies`
| Column | Type | Sharaxaad |
|---|---|---|
| id | BIGINT PK | |
| transaction_line_id | BIGINT FK | |
| sent_quantity · received_quantity · difference | INT | 400 · 300 · 100 (doses/pcs) |
| reason | ENUM(MISSING, DAMAGED, WRONG_ITEM, OTHER) | kan helaya ayaa dooranaya |
| resolution | ENUM(PENDING, RETURNED_TO_SENDER, LOST, FOUND) | parent / Admin ayaa go'aamiya |
| resolved_by · resolved_at · note | | |

#### Ledger
| Tallaabo | Ledger |
|---|---|
| Dispatch | kan diray **−400** TRANSFER_OUT |
| Confirm | kan helaya **+300** TRANSFER_IN |
| Discrepancy → RETURNED_TO_SENDER | kan diray **+100** ADJUSTMENT |
| Discrepancy → LOST | ledger cusub ma jiro → wastage report (reason LOST_IN_TRANSIT, store = kan diray) |
| Discrepancy → FOUND | kan helaya **+100** TRANSFER_IN |

Report-ka: kan helaya **Received** = waxa la xaqiijiyay (taariikhda confirm) · **In transit** = la diray, weli lama xaqiijin.

### 2b. REDISTRIBUTION (stock-ga u dhexeeya laba child, uu sameeyo parent-ka)
Marka loo baahdo, **parent-ku** wuxuu stock ka qaadi karaa hal child una wareejin karaa child kale:
- **DCC**: HF/Private hospital → HF/Private hospital (labaduba DCC-giisa). Tusaale: Hodan DCC: **HF Ciise Cabdi → HF Barwaaqo**
- **Region**: DCC → DCC, ama Government hospital ↔ DCC (labaduba Region-ka toos u hoos yimaada)

Xeerar: labada store waa inay yihiin **children tooska ah** ee xarunta samaynaysa · facility-gu laftiisu ma samayn karo · vials ayaa la geliyaa (converter) · stock-ga store-ka laga qaadayo waa in uu ku filan yahay.

Tusaale: Hodan DCC (Cali) — Ciise Cabdi → Barwaaqo, Penta 10 vials = 100 doses
1. `stock_transactions` (REDISTRIBUTION, from = Ciise Cabdi, to = Barwaaqo, initiated_by = Hodan DCC, created_by = Cali)
2. `stock_ledger`: Ciise Cabdi **−100** REDIST_OUT · Barwaaqo **+100** REDIST_IN
3. Labada facility waxay helayaan notification; liiska waxaa ku qoran "Redistribution — Cali, Hodan DCC"
**User-ku wuxuu geliyaa VIALS → app-ka ayaa u beddela doses (converter).**

Region → Hodan DCC: BCG A123 — user wuxuu qoraa **50 vials**
1. Converter: 50 × 20 = **1000 doses** (shaashadda isla markiiba way muujinaysaa: "50 vials = 1000 doses")
2. Diluent-ka: BCG Diluent **50 vials** ayaa si toos ah loogu darayaa (user wuu beddeli karaa)
3. Hubi: user-ku REGION; Hodan waa child Region; FEFO lot ayaa la soo jeediyaa; vials buuxa kaliya
4. `SELECT … FOR UPDATE` stock_balance Region/A123 → 3000 ≥ 1000 ✅
5. `stock_transactions` (TRANSFER, from Region, to Hodan DCC) + lines (vials = 50, quantity = 1000)
6. `stock_ledger`: Region **−1000** TRANSFER_OUT · Hodan DCC **+1000** TRANSFER_IN
7. `stock_balance`: Region 2000 · Hodan DCC 1000

**Qofka helaya (Hodan DCC)** — bogga **"Incoming transfers"** + notification:
| Item | Lot | Expiry | Vials | Doses |
|---|---|---|---|---|
| BCG | A123 | 2027-06 | 50 | 1000 |
| BCG Diluent | D9 | 2027-06 | 50 | 1000 |

Accessories: unit-ka iyo pack_size-ka Admin ayaa dejiya (tusaale Syringe 0.5ml: pack = Box, 1 box = 100 pcs → 5 box = 500 pcs).

### 3. USAGE (Facility)
Hodan HC, maanta (hal mar): BCG A123 — total **60**, wastage **8**, good **52**
1. Hubi: 52 + 8 = 60 ✅ · maanta usage hore ma jiro ✅
2. App: vials = ⌈60 ÷ 20⌉ = 3
3. Accessory rules: 0.05ml × 52 (good) · 5ml × 3 · BCG Diluent × 3 vial (60 dose)
4. Hubi stock-ga dhammaan (BCG, diluent, syringes) → mid ku filnayn → waa la diidaa oo dhan
5. `usage_details`
6. `stock_ledger` (Hodan HC):
   - BCG A123 **−52** USED · **−8** OPEN_VIAL_WASTE
   - BCG Diluent **−60** USED
   - Syringe 0.05ml **−52** USED · Syringe 5ml **−3** USED

Usage foomka (wastage sabab ahaan): BCG total **70** = good **52** + opened vial **8** + VVM **10** → vials = ⌈60 ÷ 20⌉ = 3 (VVM-ka 10 diluent/syringe ma qaato) · ledger: −52 USED · −8 OPEN_VIAL_WASTE · −10 WASTAGE (VVM).

### 4. WASTAGE — DCC / Region (Stock tab → lot → "Wastage")
Hodan DCC: Measles 100 dose, VVM
1. `stock_transactions` (WASTAGE) + line (reason = VVM)
2. `stock_ledger`: Hodan DCC **−100** WASTAGE

### 5. REPORT bille ah (DCC kasta)
`stock_ledger` WHERE store IN (DCC + facilities-kiisa), item, period:
| Column | Xisaab |
|---|---|
| Start | SUM(quantity) ledger ka hor bisha |
| Received | SUM(TRANSFER_IN ka yimid Region) — DCC store |
| Redistributed in / out | SUM(REDIST_IN / REDIST_OUT) DCC ↔ DCC (Region ayaa sameeyay). HF ↔ HF gudaha DCC isku dheelli → wadarta degmada isma beddesho |
| Used | SUM(USED) facilities |
| Wastage | SUM(WASTAGE + OPEN_VIAL_WASTE) |
| Balance | Start + Received − Used − Wastage |
| DCC balance | stock_balance DCC store |
| All HF balance | stock_balance facilities |

Transfers-ka DCC → facility ee gudaha degmada isma beddelaan wadarta degmada (−/+ isku dheelli).

**Government hospital** (Region toos): report-ka wuxuu u muuqdaa **saf/sheet u gaar ah** sida degmo oo kale (sida SOS, Martini, Banadir ee Excel-ka) — Received = transfers Region → hospital, Used = usage-ka hospital-ka, DCC balance = 0. Region Summary = wadarta DCC-yada + government hospitals.
**Private hospital** (DCC hoostiisa): wuxuu ku jiraa report-ka DCC-giisa sida HF kale.

### 6. MONTH CLOSING
Bisha dhammaadkeeda Admin/Region ayaa xira (`periods.status = CLOSED`) → Start-ka bisha xigta = Balance-kan, si toos ah.

---

## D. Su'aalo weli furan

✅ La go'aamiyay: Age groups / carruur → **looma baahna** (waa laga saaray) · Usage → **hal mar maalintii**, facility-ga ayaa geliya **total, wastage, good** · Open vial policy → looma baahna (wastage-ka facility ayaa geliya)

1. **"Used" report-ka** — column-ka "Used" ma **good** (52) ayuu noqonayaa, wastage-ka usage-kana (8) ma column-ka Wastage ayuu galayaa (VVM/Exp/Broken la socda)? Mise Used = total (60)?
2. **Edit xadka** — ✅ edit waa la oggol yahay, delete = Admin kaliya, late entry = DCC. ✅ Xadka edit-ka: hal mar, gudaha 2 saacadood.
3. ✅ **Items + units = Admin ayaa geliya** (base unit, pack unit, pack size). ~~Unit-ka~~ — Excel-ka header-ku wuxuu leeyahay "Received /Vials" laakiin tirooyinku (BCG 1200) waxay u eg yihiin doses. Wax walba ma doses baa?
4. **Droppers** — Excel-ka Droppers = isla tirada bOPV (doses), meel kalena ÷20 (vials). Hal dropper ma vial kasta baa?
5. **Safety box** — 1 box 100 syringe: usage kasta ma laga jaraa jajab (0.52 box)? Mise facility-ga ayaa gacanta ku gelinaya marka box la buuxiyo?
6. **Child passport, register, tally sheet** — ma stock ahaan ayaa loola socdaa? Facility-ga ma gacanta ayuu ku gelinayaa isticmaalkooda?
7. **Batch-ka transfer-ka** — user-ka ayaa dooranaya lot-ka, mise app-ka ayaa si toos ah u qaadanaya kan ugu horreeya ee dhacaya (FEFO)?
8. ✅ **Month closing** — Admin ayaa xira. Usage-ka = maanta kaliya (dib u dhac ma jiro).
9. **Receive DAMAGED** — haddii Region helo alaab jaban/VVM, si toos ah ma wastage ayay noqonaysaa?
10. **Facility → DCC celin** — expired ama stock badan, facility-gu ma DCC u celin karaa? (hadda: maya)
