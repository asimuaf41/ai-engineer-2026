// Where one app of a workspace stands, for its card in the app list. Pure, so it is easy to test.
export type AppStatus = "indexing" | "audited" | "ready" | "needs_indexing";

export const STATUS_LABEL: Record<AppStatus, string> = {
  indexing: "Indexing",
  audited: "Audited",
  ready: "Ready for first audit",
  needs_indexing: "Needs indexing",
};

// `latestIndex` is the newest index run's status; `hasReadyIndex` may be true even when a newer run failed.
export function appStatus(input: { latestIndex: string | null; hasReadyIndex: boolean; hasAudit: boolean }): AppStatus {
  if (input.latestIndex === "queued" || input.latestIndex === "running") return "indexing";
  if (input.hasAudit) return "audited";
  return input.hasReadyIndex ? "ready" : "needs_indexing";
}
