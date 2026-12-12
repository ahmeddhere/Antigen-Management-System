import { Suspense } from "react";
import { DistributionScreen } from "@/components/screen-transfers";

// Renders only after the browser Supabase session loads (see AppShell),
// so it cannot be checked for instant navigation at prerender.
export const instant = false;
export default function Page() {
  return (
    <Suspense>
      <DistributionScreen />
    </Suspense>
  );
}
