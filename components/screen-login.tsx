"use client";
import { useEffect, useState } from "react";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TODAY } from "@/lib/model";
import { Mark } from "./app-shell";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function LoginScreen() {
  const { t } = useT();
  const { ready, user, signInEmail } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState<{ field: "email" | "password"; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // full page loads after an auth change: a soft route change could reuse the router cache
  // from the signed-out state and leave the spinner running until a manual refresh
  useEffect(() => {
    if (ready && user) window.location.replace("/");
  }, [ready, user]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const addr = email.trim().toLowerCase();
    if (!EMAIL_RE.test(addr)) return setError({ field: "email", msg: t("auth.emailError") });
    if (password.length < 6) return setError({ field: "password", msg: t("auth.passwordError") });
    setError(null);
    setBusy(true);
    const err = await signInEmail(addr, password);
    if (!err) return window.location.replace("/");
    setBusy(false);
    if (err === "INVALID_CREDENTIALS") setError({ field: "password", msg: t("auth.wrongPassword") });
    else if (err === "NETWORK") setError({ field: "password", msg: t("auth.network") });
    else if (err === "TOO_MANY") setError({ field: "password", msg: t("auth.tooMany") });
    else if (err === "INACTIVE") setError({ field: "email", msg: t("auth.inactive") });
    else setError({ field: "email", msg: t("auth.noUser") });
  }

  return (
    <div className="grid min-h-dvh bg-background lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      <BrandPanel />
      <div className="flex min-h-dvh flex-col px-5">
      <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-12">
        <div className="mb-8 flex flex-col items-center text-center lg:items-start lg:text-left">
          <Mark className="mb-5 size-11 lg:hidden" />
          <h1 className="text-2xl font-semibold tracking-tight">{t("auth.title")}</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">{t("auth.sub")}</p>
        </div>

        <form onSubmit={submit} className="grid gap-5" noValidate>
          <div className="grid gap-2">
            <Label htmlFor="email">{t("auth.email")}</Label>
            <Input
              id="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={error?.field === "email" || undefined}
              aria-describedby={error?.field === "email" ? "email-err" : undefined}
              className="h-10"
            />
            {error?.field === "email" && <p id="email-err" className="text-sm text-destructive">{error.msg}</p>}
          </div>

          <div className="grid gap-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="password">{t("auth.password")}</Label>
              <span className="text-xs text-muted-foreground">{t("auth.forgotShort")}</span>
            </div>
            <div className="relative">
              <Input
                id="password"
                type={show ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={error?.field === "password" || undefined}
                aria-describedby={error?.field === "password" ? "password-err" : undefined}
                className="h-10 pr-10"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
                onClick={() => setShow((s) => !s)}
                aria-label={show ? t("auth.hide") : t("auth.show")}
              >
                {show ? <EyeOff /> : <Eye />}
              </Button>
            </div>
            {error?.field === "password" && <p id="password-err" className="text-sm text-destructive">{error.msg}</p>}
          </div>

          <Button type="submit" size="lg" disabled={busy} className="mt-1 h-10">
            {busy && <Loader2 className="animate-spin" />}
            {t("auth.signIn")}
          </Button>
        </form>
      </main>

      <footer className="py-6 text-center text-xs text-muted-foreground">
        © {TODAY.slice(0, 4)} {t("auth.rights")}
      </footer>
      </div>
    </div>
  );
}

/** decorative left half on wide screens: cold-chain box with vials, no data */
function BrandPanel() {
  const { t } = useT();
  return (
    <aside className="relative isolate hidden overflow-hidden m-3 rounded-[20px] bg-sidebar p-10 text-white lg:flex lg:flex-col">
      <div aria-hidden className="absolute inset-0 -z-10 bg-[radial-gradient(oklch(1_0_0/9%)_1px,transparent_1px)] [background-size:20px_20px] [mask-image:linear-gradient(to_bottom,black,transparent)]" />
      <div className="flex items-center gap-3">
        <Mark className="size-9 ring-white/20" />
        <span className="text-sm font-semibold tracking-tight">Banadir EPI</span>
      </div>
      <div className="flex flex-1 items-center justify-center py-10">
        <ColdChainArt className="w-full max-w-md drop-shadow-2xl" />
      </div>
      <div className="max-w-md">
        <p className="text-sm font-medium text-sidebar-foreground">Banadir EPI</p>
        <p className="mt-2 text-2xl leading-snug font-semibold tracking-tight text-balance">{t("app.tagline")}</p>
      </div>
    </aside>
  );
}

function ColdChainArt({ className }: { className?: string }) {
  const vials = [0, 1, 2, 3, 4];
  return (
    <svg viewBox="0 0 420 300" className={className} aria-hidden role="presentation">
      <defs>
        <linearGradient id="box" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#f7f6fd" />
          <stop offset="1" stopColor="#dcd7f5" />
        </linearGradient>
        <linearGradient id="glass" x1="0" x2="1">
          <stop offset="0" stopColor="oklch(1 0 0 / 0.85)" />
          <stop offset="0.5" stopColor="oklch(1 0 0 / 0.55)" />
          <stop offset="1" stopColor="oklch(1 0 0 / 0.8)" />
        </linearGradient>
      </defs>
      <rect x="40" y="110" width="340" height="170" rx="22" fill="url(#box)" />
      <rect x="40" y="96" width="340" height="34" rx="14" fill="#ece9fc" />
      <rect x="60" y="150" width="300" height="110" rx="14" fill="rgba(31,29,51,0.10)" />
      {vials.map((i) => (
        <g key={i} transform={`translate(${86 + i * 56} 40)`}>
          <rect x="4" y="0" width="26" height="14" rx="3" fill={i === 3 ? "#e9a90c" : "#6c5ce7"} />
          <rect x="0" y="12" width="34" height="8" rx="2" fill="#d9d6ea" />
          <rect x="2" y="20" width="30" height="80" rx="8" fill="url(#glass)" stroke="oklch(1 0 0 / 0.9)" />
          <rect x="6" y="56" width="22" height="40" rx="5" fill={i === 3 ? "rgba(233,169,12,0.7)" : "rgba(123,110,240,0.7)"} />
          <circle cx="17" cy="42" r="7" fill="#1f1d33" />
          <rect x="13.5" y="38.5" width="7" height="7" rx="1" fill={i === 3 ? "#e9a90c" : "#ffffff"} />
        </g>
      ))}
      <g transform="translate(300 176)">
        <rect width="54" height="64" rx="10" fill="#1f1d33" />
        <text x="27" y="32" textAnchor="middle" fontSize="16" fontWeight="600" fill="white" fontFamily="ui-sans-serif, system-ui">+4°</text>
        <rect x="12" y="44" width="30" height="6" rx="3" fill="#4ad08a" />
      </g>
      <g fill="rgba(31,29,51,0.25)">
        <rect x="80" y="176" width="180" height="10" rx="5" />
        <rect x="80" y="196" width="130" height="10" rx="5" />
        <rect x="80" y="216" width="160" height="10" rx="5" />
      </g>
    </svg>
  );
}
