import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

/** Service-role client: bypasses RLS. Server code only, after the caller was checked to be an administrator. */
export function supabaseService(): SupabaseClient {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** The signed-in caller, read from the request cookies and validated with the auth server. */
export async function callerAdmin(): Promise<{ id: string } | { error: string; status: number }> {
  const store = await cookies();
  const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: { getAll: () => store.getAll(), setAll: () => {} },
  });
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) return { error: "UNAUTHENTICATED", status: 401 };
  const { data: me } = await supabaseService().from("profiles").select("role, is_active").eq("id", user.id).maybeSingle();
  if (!me || !me.is_active || !["ADMIN", "REGION"].includes(me.role)) return { error: "FORBIDDEN", status: 403 };
  return { id: user.id };
}
