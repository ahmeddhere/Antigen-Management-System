import type { Role } from "./model";
import {
  LayoutDashboard, Boxes, Truck, Split, ClipboardCheck, FileSpreadsheet,
  MapPinned, Syringe, Users, CalendarCheck, History, type LucideIcon,
} from "lucide-react";

export type NavItem = { href: string; key: string; icon: LucideIcon; group: "main" | "admin" };

const ALL: NavItem[] = [
  { href: "/", key: "nav.dashboard", icon: LayoutDashboard, group: "main" },
  { href: "/stock", key: "nav.stock", icon: Boxes, group: "main" },
  { href: "/transfers", key: "nav.transfers", icon: Truck, group: "main" },
  // region store only (distribution.create); the shell sends anyone else back to the dashboard
  { href: "/distribution", key: "nav.distribution", icon: Split, group: "main" },
  { href: "/usage", key: "nav.usage", icon: ClipboardCheck, group: "main" },
  { href: "/reports", key: "nav.reports", icon: FileSpreadsheet, group: "main" },
  { href: "/admin/locations", key: "nav.locations", icon: MapPinned, group: "admin" },
  { href: "/admin/items", key: "nav.items", icon: Syringe, group: "admin" },
  { href: "/admin/users", key: "nav.users", icon: Users, group: "admin" },
  { href: "/admin/periods", key: "nav.periods", icon: CalendarCheck, group: "admin" },
  { href: "/admin/audit", key: "nav.audit", icon: History, group: "admin" },
];

const BY_ROLE: Record<Role, string[]> = {
  ADMIN: ALL.map((n) => n.href),
  REGION: ALL.map((n) => n.href),
  DCC: ["/", "/stock", "/transfers", "/usage", "/reports"],
  FACILITY: ["/", "/stock", "/transfers", "/usage", "/reports"],
};

export const navFor = (role: Role) => ALL.filter((n) => BY_ROLE[role].includes(n.href));
