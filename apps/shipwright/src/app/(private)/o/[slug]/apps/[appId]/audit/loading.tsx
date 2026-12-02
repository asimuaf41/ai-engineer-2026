import { AuditSkeleton } from "@/components/audit/audit-skeleton";

// Shown at once while the page reads the latest audit and its findings.
export default function Loading() {
  return <AuditSkeleton />;
}
