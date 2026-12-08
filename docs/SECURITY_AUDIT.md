# Security audit: Banadir EPI Stock

Date: 2026-12-06. Scope: `web/` (Next.js 16, proxy, admin API, client screens), `supabase/` (schema, RLS, RPCs, grants, auth config), dependencies.
Method: read every source file that guards access, then tested against the local Supabase stack. Every DB test ran inside a transaction that was rolled back, so no data changed. Web checks ran against the local dev server.

## Findings and fixes

| # | Severity | Finding | Fix | Retest |
|---|---|---|---|---|
| 1 | **Medium** | `rpc_dispatch` redistribution (`p_from` set) did not check `p_request`. Any user with `transfer.redistribute` (DCC, Region, Admin) could pass **any** request id, even one from a place outside their area. That request was then set to `DISPATCHED` and linked to the redistribution. Test: a DCC user closed a request from Dikfer to the region. | `supabase/migrations/20261206000010_security_fixes.sql`: a redistribution with a request id now fails with `INVALID_REQUEST`. The UI never sends one, so normal use does not change. | Before: request became `DISPATCHED`. After: `INVALID_REQUEST`. A normal redistribution still works. |
| 2 | Low | CSV formula injection. Report remarks (written by facility users) and audit details go into CSV exports unchanged. A cell such as `=HYPERLINK(...)` runs as a formula when a DCC, region or admin user opens the file in Excel. | `web/lib/utils.ts` `csvCell()` puts `'` before text that starts with `= + - @ tab CR`. Used in `screen-reports.tsx` and `screen-admin.tsx`. Numbers are not changed. | 5/5 unit cases pass. |
| 3 | Low | No security headers, so the app could be framed (clickjacking), plus no nosniff, referrer or permissions policy, and `X-Powered-By` was sent. | `web/next.config.ts`: CSP `frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'`, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS, `poweredByHeader: false`. | Live: all headers present on `/login`, page renders, no console errors. |
| 4 | Low | `/api/admin/users` had no CSRF check. It relied only on SameSite=Lax cookies, and `request.json()` also accepts `text/plain` bodies. | `route.ts` `guard()`: requires `application/json` and a same-host `Origin` (or no Origin), then checks for an active admin. | 7/7 cases pass: same-origin allowed; cross-site, form posts and `Origin: null` blocked. |
| 5 | Low | `v_stock` was re-created after the grants migration and picked up Supabase default grants: anon had ALL, authenticated had INSERT/UPDATE/DELETE/TRUNCATE. This could not be exploited (the join view cannot be updated and RLS covers the base tables), but the grants were wrong. | Same migration: revoke all, then grant `select` to `authenticated` only. | After: `authenticated` has SELECT only; anon gets `permission denied`. |
| 6 | Low | A non-admin user could open `/admin/*` pages by typing the URL. The database refused their data and actions, but the screens still loaded. | `components/app-shell.tsx`: a page outside the role's menu sends the user back to `/`. | Typecheck and lint pass. **Not tested with a live login** (see "Needs your check"). |
| 7 | Info | Proxy matcher `.*\.(?:svg...)` used an unescaped dot, so paths such as `/adminsvg` skipped the proxy. | `web/proxy.ts`: `\\.` | Live: `/adminsvg` now redirects to `/login`; static files still load. |
| 8 | Low | Auth accepted 6-character passwords, while the admin API requires 8. | `supabase/config.jsonc` `minimum_password_length: 8` (local stack). | Config only. A hosted project needs the same setting in its dashboard. |

## Verified as secure (tested or read in source)

- **Sign-up**: disabled; anonymous sign-in disabled. Accounts are created only by an admin through the service-role route.
- **Passwords**: stored only by Supabase Auth (bcrypt hash in `auth.users`). `profiles` has no password column. The app never logs or stores passwords.
- **Sessions**: JWT lasts 1 h, refresh token rotation is on, and the proxy and admin route use `getUser()` (checked by the server), not `getSession()`. Sign-out clears the session.
- **Unauthenticated access**: `/` and `/api/admin/users` return 307 to `/login`. Anon role: `permission denied` on RPCs, tables and views (T12).
- **RLS**: on all 16 tables. Reads are limited to the user's own place and the places below it. A facility user sees 0 rows of other stock or transactions, 0 audit rows and only their own profile (T1, T11).
- **No direct writes**: insert/update/delete revoked. `update stock_balance` and `insert audit_log` are refused (T5). Ledger and audit log are append-only through triggers.
- **Privilege escalation**: a facility user who sets their own role to ADMIN gets `FORBIDDEN` (T2). Admin RPCs called by a DCC user get `FORBIDDEN` (T8). Cancel needs the admin role (T6).
- **IDOR**: deciding another place's request (T3), late usage for a facility that is not your child (T4), confirming another place's transfer (T10) and wasting stock you do not hold (T7) are all refused.
- **SECURITY DEFINER**: every function sets `search_path = ''`. The `app` schema is not exposed through the API (`schemas: public, graphql_public`).
- **SQL injection**: no dynamic SQL (`EXECUTE`). PostgREST parameterises every query. The only string-built filter (`.or()` in the admin route) uses an id that was first checked against a UUID pattern.
- **XSS**: React escapes all output. The only `dangerouslySetInnerHTML` (`ui/chart.tsx`) uses keys and colours set in code, not data.
- **Secrets**: the service-role key is server-only (`server-only` import, not `NEXT_PUBLIC_`). `.env*` is in `.gitignore`.
- **CORS**: the Next API sets no CORS headers, so other origins cannot read responses.
- **File uploads**: the app has none.

## Remaining risks and recommendations

1. **`ADMIN-LOGIN.local.txt`** (project root) is a plain-text credentials file. It was not opened in this audit. Delete it, or move its contents to a password manager, and make sure it is never committed or deployed.
2. **Migrations not applied locally.** `20261129000007_drop_supply_rules` and the new `20261206000010_security_fixes` are pending in the local DB. To apply both, run `npx supabase migration up`. Note that 0007 drops `item_accessory_rules`, as the earlier plan intended.
3. **Auth cookies are not HttpOnly.** This is how `@supabase/ssr` works, because the browser client reads them. Any future XSS would let an attacker steal sessions. No XSS was found. The next step up is a full CSP with nonces (`script-src`).
4. **Deactivated users** keep a valid token for up to 1 h. RLS gives them nothing except reference data (places, items, lots, months). For an instant cut-off, also ban the account in Auth on deactivation, from the service-role route.
5. **Dependencies.** `npm audit` reports 1 critical (`cross-spawn` 7.0.6, Windows command injection) and 1 low (`minimatch`). Both come only through dev and CLI tools (eslint, the shadcn CLI), not the running app. Fix: `npm audit fix` in `web/`.
6. **Hosted deployment** cannot be checked from source: HTTPS, Supabase project settings (sign-up off, password length, rate limits, site URL), and making sure `NEXT_PUBLIC_DEMO_PASSWORD` is not set. The code no longer reads that variable, so remove it from `.env.local`.
7. **Rate limiting**: sign-in relies on Supabase Auth limits (30 per 5 min per IP locally). The admin API has no limit of its own; it is admin-only.
8. Backup folders `.redesign-backup/` and `.ui-backup-2026-12-06/` hold copies of old code. Keep them out of any deploy.
9. The test runs used a few transaction reference numbers (sequences do not roll back), so refs such as `RD-2612-00097` will be skipped. This has no other effect.

## Needs your check

- Sign in as a non-admin and open `/admin/users`. You should be sent back to the dashboard.
- Sign in as an admin and create or edit a user. This should still work with the CSRF guard. The audit had no password for any local account, so these flows were not run with a live login.
