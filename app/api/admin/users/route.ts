// Account operations that need the Supabase Auth admin API: create, change email, set password, delete.
// Administrators and the region store only. Profile fields (name, role, place, permissions, active) use rpc_profile_update.
import { NextResponse } from "next/server";
import { callerAdmin, supabaseService } from "@/lib/supabase/admin";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLES = ["ADMIN", "REGION", "DCC", "FACILITY"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// same rule as rpc_profile_update
const PHONE_RE = /^\+?[0-9 ()-]{6,20}$/;
// bcrypt reads at most 72 bytes; a longer password would be cut without telling anyone
const PASSWORD_MAX = 72;

const fail = (code: string, status = 400, detail?: string) => NextResponse.json({ code, detail }, { status });

/**
 * CSRF guard: the screen sends JSON from this same origin. A cross-site form or fetch either carries a
 * foreign Origin or cannot set content-type application/json without a CORS preflight (which is refused).
 */
function crossSite(request: Request): boolean {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== (request.headers.get("x-forwarded-host") ?? request.headers.get("host"));
  } catch {
    return true;
  }
}

/** checks every request: same origin first, then a signed-in active administrator */
async function guard(request: Request) {
  if (crossSite(request)) return { error: "FORBIDDEN", status: 403 } as const;
  return callerAdmin();
}

async function audit(userId: string, action: string, record: string, data: Record<string, unknown> | null) {
  await supabaseService().from("audit_log").insert({ user_id: userId, action, table_name: "auth.users", record_id: record, new: data });
}

/** create an account + profile */
export async function POST(request: Request) {
  const me = await guard(request);
  if ("error" in me) return fail(me.error, me.status);

  const b = await request.json().catch(() => null);
  if (!b || typeof b !== "object") return fail("INVALID_INPUT");
  const email = String(b.email ?? "").trim().toLowerCase();
  const password = String(b.password ?? "");
  const fullName = String(b.full_name ?? "").trim();
  const phone = b.phone ? String(b.phone).trim() : "";
  const locationId = Number(b.location_id);
  if (!EMAIL_RE.test(email) || email.length > 254) return fail("INVALID_EMAIL");
  if (password.length < 8 || new TextEncoder().encode(password).length > PASSWORD_MAX) return fail("WEAK_PASSWORD");
  if (!fullName) return fail("NAME_REQUIRED");
  if (fullName.length > 100) return fail("TOO_LONG");
  if (phone && !PHONE_RE.test(phone)) return fail("INVALID_PHONE");
  if (!ROLES.includes(b.role)) return fail("INVALID_ROLE");
  if (!Number.isInteger(locationId) || locationId <= 0) return fail("LOCATION_REQUIRED");

  const sb = supabaseService();
  // check the place before an account exists, so a bad place never leaves a half-made account
  const { data: place, error: placeErr } = await sb.from("locations").select("level, is_active").eq("id", locationId).maybeSingle();
  if (placeErr) return fail("PROFILE_ERROR", 500, placeErr.message);
  if (!place) return fail("LOCATION_REQUIRED");
  if (!place.is_active) return fail("PARENT_INACTIVE");
  const levelFor: Record<string, string> = { ADMIN: "REGION", REGION: "REGION", DCC: "DCC", FACILITY: "FACILITY" };
  if (levelFor[b.role] !== place.level) return fail("ROLE_LOCATION_MISMATCH");

  const { data: created, error } = await sb.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });
  if (error || !created.user) return fail(error?.message?.toLowerCase().includes("already") ? "EMAIL_TAKEN" : "AUTH_ERROR", 400, error?.message);

  const { error: pErr } = await sb.from("profiles").insert({
    id: created.user.id,
    email,
    full_name: fullName,
    phone: phone || null,
    role: b.role,
    location_id: locationId,
    is_active: b.is_active !== false,
  });
  if (pErr) {
    // keep auth and profiles in step: no account without a profile
    await sb.auth.admin.deleteUser(created.user.id);
    return fail(pErr.message.includes("ROLE_LOCATION_MISMATCH") ? "ROLE_LOCATION_MISMATCH" : "PROFILE_ERROR", 400, pErr.message);
  }
  await audit(me.id, "user.create", email, { role: b.role, location_id: b.location_id });
  return NextResponse.json({ id: created.user.id });
}

/** change email and/or set a new password */
export async function PATCH(request: Request) {
  const me = await guard(request);
  if ("error" in me) return fail(me.error, me.status);

  const b = await request.json().catch(() => null);
  const id = String(b?.id ?? "");
  if (!UUID_RE.test(id)) return fail("NOT_FOUND", 404);
  const sb = supabaseService();
  const changes: { email?: string; password?: string; email_confirm?: boolean } = {};

  if (b?.email !== undefined) {
    const email = String(b.email).trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 254) return fail("INVALID_EMAIL");
    changes.email = email;
    changes.email_confirm = true;
  }
  if (b?.password !== undefined) {
    const pw = String(b.password);
    if (pw.length < 8 || new TextEncoder().encode(pw).length > PASSWORD_MAX) return fail("WEAK_PASSWORD");
    changes.password = String(b.password);
  }
  if (!changes.email && !changes.password) return fail("NOTHING_TO_CHANGE");

  const { data: prof, error: findErr } = await sb.from("profiles").select("email").eq("id", id).maybeSingle();
  if (findErr) return fail("PROFILE_ERROR", 500, findErr.message);
  if (!prof) return fail("NOT_FOUND", 404);
  if (changes.email && changes.email === prof.email && !changes.password) return fail("NOTHING_TO_CHANGE");

  const { error } = await sb.auth.admin.updateUserById(id, changes);
  if (error) return fail(error.message.toLowerCase().includes("already") ? "EMAIL_TAKEN" : "AUTH_ERROR", 400, error.message);
  if (changes.email) {
    // the sign-in email changed: the profile must say the same, or the screens show the old address
    const { error: pErr } = await sb.from("profiles").update({ email: changes.email }).eq("id", id);
    if (pErr) return fail(pErr.code === "23505" ? "EMAIL_TAKEN" : "PROFILE_ERROR", 400, pErr.message);
  }
  await audit(me.id, changes.password ? "user.password_reset" : "user.email", id, changes.email ? { email: changes.email } : null);
  return NextResponse.json({ ok: true });
}

/** delete an account that has no history; otherwise deactivate it instead */
export async function DELETE(request: Request) {
  const me = await guard(request);
  if ("error" in me) return fail(me.error, me.status);

  const b = await request.json().catch(() => null);
  const id = String(b?.id ?? "");
  if (!UUID_RE.test(id)) return fail("NOT_FOUND", 404);
  if (id === me.id) return fail("SELF_LOCKOUT");

  const sb = supabaseService();
  const checks = await Promise.all([
    sb.from("stock_transactions").select("id", { count: "exact", head: true }).or(`created_by.eq.${id},received_by.eq.${id}`),
    sb.from("stock_requests").select("id", { count: "exact", head: true }).or(`requested_by.eq.${id},decided_by.eq.${id}`),
  ]);
  if (checks.some((c) => (c.count ?? 0) > 0)) return fail("IN_USE", 409, "This person has history. Deactivate the account instead.");

  const { data: prof } = await sb.from("profiles").select("email").eq("id", id).maybeSingle();
  const { error } = await sb.auth.admin.deleteUser(id);
  if (error) return fail("AUTH_ERROR", 400, error.message);
  await audit(me.id, "user.delete", prof?.email ?? id, null);
  return NextResponse.json({ ok: true });
}
