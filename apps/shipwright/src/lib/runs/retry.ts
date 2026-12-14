// "Try again, or give up?" for a step (Day 19). Pure.
// The answer comes from how many times the step STARTED (run_steps.attempt in the database), not from the SDK's counter, so it is
// the same whichever way the workflow engine retries.
export const MAX_TRIES = 2; // one try and one more

// `tries` = how many times the step has started so far (including the one that just failed).
export const shouldRetry = (tries: number): boolean => tries < MAX_TRIES;

// How long to wait before the second try after the provider said "too busy". Bounded: a long wait would hold the whole audit.
export const MAX_RETRY_WAIT_S = 60;
export const DEFAULT_RETRY_WAIT_S = 20;
export const retryWaitSeconds = (hint: number | null | undefined): number => {
  if (hint === null || hint === undefined || !Number.isFinite(hint) || hint <= 0) return DEFAULT_RETRY_WAIT_S;
  return Math.min(MAX_RETRY_WAIT_S, Math.ceil(hint));
};
