// "Retrying will not change the plan" (Day 21, part E). The plan gates refuse with SWB01 (needs a plan) or SWB02 (audit limit); a retry
// asks the same question and gets the same answer. Call this first in a catch block that would otherwise rethrow for a retry.
// Today the workflows never start a fix or a scan (the actions do, before the event is sent), so this is the guard for the callers
// that will (push and scheduled audits).
import { NonRetriableError } from "inngest";
import { isBillingBlock } from "@/lib/billing/errors";

export function stopIfBillingBlock(error: unknown): void {
  if (isBillingBlock(error)) throw new NonRetriableError(error.message, { cause: error });
}
