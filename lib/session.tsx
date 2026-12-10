"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { supabaseBrowser } from "./supabase/client";
import { loadLive } from "./live";
import { descendantsOf, locations, type Location, type Role, type User } from "./model";

export type SignInError = "INVALID_CREDENTIALS" | "INACTIVE" | "NO_PROFILE" | "NETWORK" | "TOO_MANY";

type Profile = {
  id: string;
  email: string;
  full_name: string;
  phone: string | null;
  role: Role;
  is_active: boolean;
  location_id: number;
};

type Session = {
  ready: boolean;
  user: User | null;
  location: Location | null;
  /** own store + every store below it */
  scope: string[];
  signInEmail: (email: string, password: string) => Promise<SignInError | null>;
  signOut: () => Promise<void>;
  can: (perm: string) => boolean;
  /** bumps after every data load; the shell remounts screens on change */
  version: number;
  /** reload data from Supabase after a write */
  reload: () => Promise<void>;
  loadError: string | null;
};

// Mirrors app.role_perms() in supabase/migrations/20261129000002_engine.sql (the database is the real check).
const ROLE_PERMS: Record<Role, string[]> = {
  ADMIN: ["*"],
  REGION: ["receive.create", "transfer.create", "transfer.redistribute", "distribution.create", "request.approve", "wastage.create", "discrepancy.resolve", "stock.view", "report.view", "report.export"],
  DCC: ["transfer.create", "transfer.redistribute", "request.create", "request.approve", "usage.late_entry", "wastage.create", "discrepancy.resolve", "stock.view", "report.view", "report.export"],
  FACILITY: ["request.create", "usage.create", "usage.edit", "wastage.create", "stock.view", "report.view"],
};

/** The signed-in person, from public.profiles. */
function toUser(p: Profile): User {
  return {
    id: p.id,
    name: p.full_name,
    email: p.email,
    phone: p.phone ?? "",
    role: p.role,
    locationId: String(p.location_id),
    active: p.is_active,
    lastSeen: "",
  };
}

const Ctx = createContext<Session | null>(null);

/** tables whose changes reload the data (all are in the supabase_realtime publication, migration 20261209000014) */
const LIVE_TABLES = [
  "locations", "profiles", "items", "item_accessory_rules", "batches",
  "stock_requests", "stock_transactions", "stock_transaction_lines", "transfer_discrepancies",
  "stock_ledger", "stock_balance", "periods", "audit_log",
] as const;

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [version, setVersion] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadData = useCallback(async (p: Profile) => {
    try {
      await loadLive(supabaseBrowser(), { locationId: p.location_id });
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    }
    setVersion((v) => v + 1);
  }, []);

  const loadProfile = useCallback(
    async (uid: string | undefined) => {
      if (!uid) {
        setProfile(null);
        return null;
      }
      const sb = supabaseBrowser();
      const { data, error } = await sb
        .from("profiles")
        .select("id, email, full_name, phone, role, is_active, location_id")
        .eq("id", uid)
        .maybeSingle<Profile>();
      if (error) console.error("profile load failed:", error.message);
      if (!data || !data.is_active) {
        // A valid auth cookie with no usable profile (missing, inactive or unreadable) must not stay:
        // the proxy would send /login back to / and the app would send / back to /login, forever.
        // Local sign-out clears the cookie without a network call, so both sides agree on "signed out".
        await sb.auth.signOut({ scope: "local" });
        setProfile(null);
        return null;
      }
      await loadData(data);
      setProfile(data);
      return data;
    },
    [loadData],
  );

  const reload = useCallback(async () => {
    if (profile) await loadData(profile);
  }, [profile, loadData]);

  // Real time: any change to data this user can see reloads it. Changes that arrive together become one
  // reload, and a reload never overlaps another. Also catches up when the tab comes back or the network returns.
  useEffect(() => {
    if (!profile) return;
    const sb = supabaseBrowser();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let again = false;
    const run = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        await loadData(profile);
      } finally {
        running = false;
        if (again) {
          again = false;
          void run();
        }
      }
    };
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void run(), 500);
    };
    const channel = sb.channel(`live-${profile.id}`);
    for (const table of LIVE_TABLES) channel.on("postgres_changes", { event: "*", schema: "public", table }, soon);
    channel.subscribe();
    const onVisible = () => {
      if (document.visibilityState === "visible") soon();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", soon);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", soon);
      void sb.removeChannel(channel);
    };
  }, [profile, loadData]);

  useEffect(() => {
    const sb = supabaseBrowser();
    let alive = true;
    sb.auth.getSession().then(async ({ data }) => {
      await loadProfile(data.session?.user.id);
      if (alive) setReady(true);
    });
    const { data: sub } = sb.auth.onAuthStateChange((event, s) => {
      if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED") void loadProfile(s?.user.id);
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, [loadProfile]);

  const signInEmail = useCallback(
    async (email: string, password: string): Promise<SignInError | null> => {
      const sb = supabaseBrowser();
      const { data, error } = await sb.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
      if (error) return error.status === 400 ? "INVALID_CREDENTIALS" : error.status === 429 ? "TOO_MANY" : "NETWORK";
      // only check the profile here; the page load that follows sign-in loads the data once
      const { data: p } = await sb.from("profiles").select("is_active").eq("id", data.user.id).maybeSingle<{ is_active: boolean }>();
      if (!p) {
        await sb.auth.signOut();
        return "NO_PROFILE";
      }
      if (!p.is_active) {
        await sb.auth.signOut();
        return "INACTIVE";
      }
      return null;
    },
    [],
  );

  const signOut = useCallback(async () => {
    await supabaseBrowser().auth.signOut();
    setProfile(null);
  }, []);

  const value = useMemo<Session>(() => {
    const user = profile ? toUser(profile) : null;
    const location = user ? (locations.find((l) => l.id === user.locationId) ?? null) : null;
    const scope = location ? [location.id, ...descendantsOf(location.id).map((l) => l.id)] : [];
    const can = (perm: string) => {
      if (!user) return false;
      const p = ROLE_PERMS[user.role];
      return p.includes("*") || p.includes(perm);
    };
    return { ready, user, location, scope, signInEmail, signOut, can, version, reload, loadError };
    // version is listed so location/scope are recomputed after the collections are refilled
  }, [ready, profile, signInEmail, signOut, version, reload, loadError]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useSession outside SessionProvider");
  return c;
}
