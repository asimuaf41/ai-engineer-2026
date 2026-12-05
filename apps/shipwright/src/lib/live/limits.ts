// The limits of one live run (Day 17). Pure.
import { LiveLimitError } from "./types.ts";

export const REQUEST_TIMEOUT_MS = 8_000;
export const MAX_TABLES = 40;
export const MAX_REQUESTS = 60;
export const RUN_TIMEOUT_MS = 45_000;

export type Budget = {
  // Call before every request to the founder's project. Returns the signal that stops that request (8 s, or the end of the run).
  take(): AbortSignal;
  readonly used: number;
};

export function createBudget(options: { maxRequests?: number; runMs?: number; requestMs?: number; now?: () => number } = {}): Budget {
  const maxRequests = options.maxRequests ?? MAX_REQUESTS;
  const runMs = options.runMs ?? RUN_TIMEOUT_MS;
  const requestMs = options.requestMs ?? REQUEST_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const started = now();
  let used = 0;
  return {
    take() {
      const left = runMs - (now() - started);
      if (left <= 0) throw new LiveLimitError("time");
      if (used >= maxRequests) throw new LiveLimitError("requests");
      used += 1;
      return AbortSignal.timeout(Math.max(1, Math.min(requestMs, left)));
    },
    get used() {
      return used;
    },
  };
}
