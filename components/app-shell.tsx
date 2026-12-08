"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { useTheme } from "next-themes";
import {
  ChevronRight, ChevronsUpDown, Languages, LogOut, Monitor, Moon, Sun,
} from "lucide-react";
import { useSession } from "@/lib/session";
import { useT } from "@/lib/i18n";
import { navFor, type NavItem } from "@/lib/nav";
import { incomingFor, requestsToApprove } from "@/lib/data";
import { locById, roleLabel } from "@/lib/model";
import { cn } from "@/lib/utils";
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu,
  SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarRail, SidebarTrigger, useSidebar,
} from "@/components/ui/sidebar";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { NotificationBell } from "@/components/notifications";

export function Mark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "grid place-items-center rounded-lg bg-gradient-to-br from-primary to-[color-mix(in_oklch,var(--primary)_70%,var(--success))] text-primary-foreground shadow-xs ring-1 ring-black/5 ring-inset",
        className,
      )}
      aria-hidden
    >
      <svg viewBox="0 0 16 16" className="size-[55%]">
        <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <rect x="5" y="5" width="6" height="6" rx="1" fill="currentColor" />
      </svg>
    </span>
  );
}

const initials = (n: string) => n.split(" ").map((p) => p[0]).join("").slice(0, 2);
const isActive = (path: string, href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(href + "/"));

function useNavCounts() {
  const { location } = useSession();
  if (!location) return {} as Record<string, number>;
  return {
    "/transfers": incomingFor(location.id).length + requestsToApprove(location.id).length,
  } as Record<string, number>;
}

function PlaceSwitcher() {
  const { user, location } = useSession();
  const { t } = useT();
  if (!user || !location) return null;
  // the place is fixed by the administrator, nothing to switch
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton size="lg" className="pointer-events-none">
          <Mark className="size-8" />
          <div className="grid flex-1 text-left leading-tight">
            <span className="truncate text-sm font-semibold tracking-tight text-foreground">{location.name}</span>
            <span className="truncate text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{roleLabel(t, user.role, location)}</span>
          </div>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function UserMenu() {
  const { user, signOut } = useSession();
  const { t, lang, setLang } = useT();
  const { theme, setTheme } = useTheme();
  const { isMobile } = useSidebar();
  if (!user) return null;
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent">
              <Avatar className="size-8 rounded-lg">
                <AvatarFallback className="rounded-lg bg-primary/10 text-xs font-semibold text-primary">{initials(user.name)}</AvatarFallback>
              </Avatar>
              <div className="grid flex-1 text-left leading-tight">
                <span className="truncate text-sm font-medium text-foreground">{user.name}</span>
                <span className="truncate text-xs text-muted-foreground">{user.email}</span>
              </div>
              <ChevronsUpDown className="ml-auto size-4 text-muted-foreground" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-60" side={isMobile ? "bottom" : "right"} align="end" sideOffset={6}>
            <DropdownMenuGroup>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Languages /> {t("menu.language")}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuRadioGroup value={lang} onValueChange={(v) => setLang(v as "en" | "so")}>
                    <DropdownMenuRadioItem value="en">English</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="so">Soomaali</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Sun /> {t("menu.theme")}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
                    <DropdownMenuRadioItem value="light"><Sun /> {t("menu.light")}</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="dark"><Moon /> {t("menu.dark")}</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="system"><Monitor /> {t("menu.system")}</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={async () => {
                await signOut();
                // full page load: drops the router cache and the last user's data held in memory
                window.location.replace("/login");
              }}
            >
              <LogOut /> {t("auth.signOut")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function NavGroup({ label, items: list, counts }: { label?: string; items: NavItem[]; counts: Record<string, number> }) {
  const path = usePathname();
  const { t } = useT();
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarGroup>
      {label && <SidebarGroupLabel>{label}</SidebarGroupLabel>}
      <SidebarMenu>
        {list.map((n) => {
          const Icon = n.icon;
          return (
            <SidebarMenuItem key={n.href}>
              <SidebarMenuButton asChild isActive={isActive(path, n.href)} tooltip={t(n.key)}>
                <Link href={n.href} onClick={() => setOpenMobile(false)}>
                  <Icon />
                  <span>{t(n.key)}</span>
                </Link>
              </SidebarMenuButton>
              {!!counts[n.href] && <SidebarMenuBadge className="rounded-full bg-primary text-[10px] font-semibold text-primary-foreground tabular">{counts[n.href]}</SidebarMenuBadge>}
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}

function AppSidebar() {
  const { user } = useSession();
  const { t } = useT();
  const counts = useNavCounts();
  if (!user) return null;
  const nav = navFor(user.role);
  return (
    <Sidebar collapsible="icon" variant="inset">
      <SidebarHeader>
        <PlaceSwitcher />
      </SidebarHeader>
      <SidebarContent>
        <NavGroup label={t("nav.workGroup")} items={nav.filter((n) => n.group === "main")} counts={counts} />
        {nav.some((n) => n.group === "admin") && <NavGroup label={t("nav.adminGroup")} items={nav.filter((n) => n.group === "admin")} counts={counts} />}
      </SidebarContent>
      <SidebarFooter>
        <UserMenu />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const { t } = useT();
  const dark = resolvedTheme === "dark";
  return (
    <Button variant="ghost" size="icon" aria-label={t("menu.theme")} title={t("menu.theme")} onClick={() => setTheme(dark ? "light" : "dark")}>
      <Sun className="hidden dark:block" />
      <Moon className="dark:hidden" />
    </Button>
  );
}

const TITLES: Record<string, string> = {
  "/": "nav.dashboard",
  "/stock": "nav.stock",
  "/transfers": "nav.transfers",
  "/usage": "nav.usage",
  "/reports": "nav.reports",
  "/admin/locations": "nav.locations",
  "/admin/items": "nav.items",
  "/admin/users": "nav.users",
  "/admin/periods": "nav.periods",
  "/admin/audit": "nav.audit",
};

export function AppShell({ children }: { children: React.ReactNode }) {
  const { ready, user, location, version, loadError } = useSession();
  const { t } = useT();
  const path = usePathname();

  // pages outside the role's menu (e.g. /admin for non-administrators) go back to the dashboard;
  // the database refuses their data and actions anyway
  const allowed = !user || navFor(user.role).some((n) => n.href === path);

  useEffect(() => {
    if (ready && !user) window.location.replace("/login");
    else if (ready && !allowed) window.location.replace("/");
  }, [ready, user, allowed]);

  if (!ready || !user || !location || !allowed) {
    return <div className="min-h-dvh" />;
  }

  const parent = location.parentId ? locById(location.parentId).name : null;

  return (
    <SidebarProvider>
      <AppSidebar />
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur-lg supports-[backdrop-filter]:bg-background/70 sm:px-4 md:rounded-t-xl">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
          <nav aria-label="breadcrumb" className="min-w-0 flex-1">
            <ol className="flex min-w-0 items-center gap-1.5 text-sm">
              {path.startsWith("/admin") && (
                <>
                  <li className="hidden truncate text-muted-foreground sm:block">{t("nav.adminGroup")}</li>
                  <li aria-hidden className="hidden text-muted-foreground/60 sm:block">
                    <ChevronRight className="size-3.5" />
                  </li>
                </>
              )}
              <li aria-current="page" className="truncate font-medium">{t(TITLES[path] ?? "nav.dashboard")}</li>
            </ol>
          </nav>
          <NotificationBell />
          <ThemeToggle />
        </header>
        <div className="mx-auto w-full max-w-7xl flex-1 px-4 pt-6 pb-10 sm:px-6 lg:px-8">
          {parent && <p className="sr-only">{parent}</p>}
          {loadError && (
            <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive-soft/50 px-4 py-3 text-sm">
              {t("live.loadError")} <span className="font-mono text-xs text-muted-foreground">{loadError}</span>
            </p>
          )}
          {/* remount screens when fresh data arrives from Supabase */}
          <div key={path} className="page-in">
            <div key={version} className="contents">
              {children}
            </div>
          </div>
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
