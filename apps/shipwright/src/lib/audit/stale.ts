// "Is this audit still going, or was it cut off?" Pure, so it can be tested.
//
// Two clocks, on purpose:
//  - After STALE_AUDIT_MS (6 min) a scan that still says "running" has surely lost its process (the audit stops itself at 280 s and
//    saving takes seconds). The page says "stopped" and stops polling.
//  - But the DATABASE only clears such a scan when the next audit starts, and only after DB_CLEANUP_MS (30 min, in start_scan).
//    Until then a new audit would be refused with "already running". So the "Run audit" button comes back only after that.
export const STALE_AUDIT_MS = 6 * 60 * 1000;
export const DB_CLEANUP_MS = 30 * 60 * 1000;

const isActive = (status: string) => status === "running" || status === "queued";
const age = (createdAt: string, now: Date) => now.getTime() - new Date(createdAt).getTime();

export const isStopped = (status: string, createdAt: string, now: Date): boolean => isActive(status) && age(createdAt, now) > STALE_AUDIT_MS;

// Would start_scan accept a new audit right now? (Same rule as the database: no active scan, or one older than 30 minutes.)
export const canRunAgain = (status: string, createdAt: string, now: Date): boolean => !isActive(status) || age(createdAt, now) >= DB_CLEANUP_MS;
