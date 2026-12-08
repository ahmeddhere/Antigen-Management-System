import { LocationsScreen } from "@/components/screen-admin";

// Renders only after the browser Supabase session loads (see AppShell),
// so it cannot be checked for instant navigation at prerender.
export const instant = false;
export default function Page() {
  return <LocationsScreen />;
}
