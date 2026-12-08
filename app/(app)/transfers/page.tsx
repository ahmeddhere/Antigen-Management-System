import { Suspense } from "react";
import TransfersScreen from "@/components/screen-transfers";

// Renders only after the browser Supabase session loads (see AppShell),
// so it cannot be checked for instant navigation at prerender.
export const instant = false;
export default function Page() {
  return (
    <Suspense>
      <TransfersScreen />
    </Suspense>
  );
}
