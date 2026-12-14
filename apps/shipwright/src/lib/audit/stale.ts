// "Is this audit still going, or was it lost?" Pure, so it can be tested.
//
// One clock, the same as the database's (Day 19): a scan counts as lost when it has shown NO SIGN OF LIFE for 20 minutes. Every step the
// workflow moves refreshes `heartbeat_at`, so a long audit that is still working (retries, a busy provider, waiting behind another run
// of the workspace) is never called "stopped". Before Day 19 this was "6 minutes since it was created", which would have hidden a healthy
// durable audit. When the clock runs out the database frees the app at once: the next audit start (or the 10-minute sweeper) fails it.
export const STUCK_AFTER_MS = 20 * 60 * 1000;

const isActive = (status: string) => status === "running" || status === "queued";
// The last sign of life: the heartbeat, else when it started, else when it was created.
const quietFor = (lastSeenAt: string, now: Date) => now.getTime() - new Date(lastSeenAt).getTime();

export const isStopped = (status: string, lastSeenAt: string, now: Date): boolean => isActive(status) && quietFor(lastSeenAt, now) > STUCK_AFTER_MS;

// Would queue_scan accept a new audit now? No active scan, or one that has been quiet for 20 minutes (the database clears it).
export const canRunAgain = (status: string, lastSeenAt: string, now: Date): boolean => !isActive(status) || quietFor(lastSeenAt, now) >= STUCK_AFTER_MS;
