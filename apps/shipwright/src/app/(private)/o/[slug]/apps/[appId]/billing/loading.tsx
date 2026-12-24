import { BillingSkeleton } from "@/components/billing/billing-skeleton";

// Shown at once while the page reads the plan.
export default function Loading() {
  return <BillingSkeleton />;
}
