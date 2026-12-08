# Banadir EPI Stock

Vaccine stock for Banadir Region: receive, request, transfer, daily usage, wastage, monthly reports.

- root: Next.js 16 app (App Router, shadcn/ui), web + mobile PWA: `app/`, `components/`, `hooks/`, `lib/`, `public/`
- `supabase/` PostgreSQL schema, stock engine, RPCs, RLS, seed (Supabase CLI)
- `docs/` plan, implementation plan, database design v2

## Run locally

Requirements: Docker Desktop running, Node 20+.

1. Start the database (first run downloads images, a few minutes):

       npx supabase start

   Studio (tables, SQL editor): http://127.0.0.1:54323

2. Create `.env.local` (values from `npx supabase status -o env`):

       NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
       NEXT_PUBLIC_SUPABASE_ANON_KEY=<PUBLISHABLE_KEY or ANON_KEY>
       NEXT_PUBLIC_DEMO_PASSWORD=Demo1234!

   `NEXT_PUBLIC_DEMO_PASSWORD` is for local demos only. Leave it out anywhere real.

3. Start the app:

       npm install
       npm run dev -- -p 3100

   Open http://localhost:3100

## Demo accounts (local seed, password Demo1234!)

| Role | Email | Place |
|---|---|---|
| Admin | faadumo.cali@banadir.example | Banadir Region |
| Region store | cabdullahi.nuur@banadir.example | Banadir Region |
| DCC | cali.xasan@banadir.example | Hodan DCC |
| Health facility | ruqiya.maxamed@banadir.example | Hodan Health Center |

## Database

- Reset to a clean demo state: `npx supabase db reset` (runs every migration and `supabase/seed.sql`)
- Ledger check: `select * from app.check_invariants();` must return no rows
- Clients only read (RLS). Every change goes through `public.rpc_*`, every stock change through `app.stock_post()`.

## Status

- Done: schema v2, stock engine, RPCs, RLS, seed, real email login and route protection.
- Live data: after sign-in `lib/live.ts` loads everything the user may see (RLS) into the shapes the screens read, so Dashboard, Stock and the other screens show database data.
- Writes wired to the database: wastage, usage (save, DCC late entry, one correction within 2 hours), transfers (confirm with differences, request create/approve/reject, send, redistribution, monthly distribution, receive, resolve differences).
- Administration (ADMIN role only, enforced in the database by `app.require_admin()`): locations, items, lots, users, month closing and reopening, audit log. Accounts (create, email, password, delete) go through `app/api/admin/users` with the server-only `SUPABASE_SERVICE_ROLE_KEY`. Delete works only for records without history; otherwise deactivate.
- Still demo-only: reports R1-R4 numbers. Next: report SQL functions.
