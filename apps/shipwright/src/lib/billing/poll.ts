// "Confirming your payment…" (Day 21, part F). After Stripe sends the person back, the webhook may not have written the plan yet.
// The page asks the server every 2 seconds, at most 15 times (30 seconds), then says so honestly. Pure: the schedule only.
export const POLL_EVERY_MS = 2000;
export const POLL_MAX_TRIES = 15;

export type PollPhase = "confirming" | "still_confirming";

// `tries` = how many answers we have had so far without a paid plan.
export const pollPhase = (tries: number): PollPhase => (tries >= POLL_MAX_TRIES ? "still_confirming" : "confirming");

// Wait before the next ask, or null when we have asked enough.
export const nextPollDelayMs = (tries: number): number | null => (tries >= POLL_MAX_TRIES ? null : POLL_EVERY_MS);

// 15 x 2 s: the longest the "Confirming…" screen can last.
export const POLL_TOTAL_MS = POLL_EVERY_MS * POLL_MAX_TRIES;
