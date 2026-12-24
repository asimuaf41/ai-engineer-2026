// "Did this payment go through?" for the page Stripe sends people back to (Day 21, part F). The success-page door: it reads the
// checkout session from Stripe (never from the address bar), checks the session belongs to THIS workspace and THIS app, and applies it.
// Applying is safe to repeat (same payment = same row), so the webhook and this page can both do it. Stripe and the database come in
// as `deps`, so tests run without either. Logs carry ids and words only.
import type { ApplyStatus, SessionLike } from "./apply-core.ts";

// A checkout session id from the address. Strict on purpose: it goes to Stripe's API as a path.
export const SESSION_ID = /^cs_(?:test|live)_[A-Za-z0-9]{8,200}$/;

export type ConfirmState =
  | "confirmed" // the plan is on (or was already)
  | "waiting" // Stripe has not marked it paid yet: ask again
  | "not_yours" // no such session, or it belongs to another workspace or app: show nothing about it
  | "error"; // we could not tell, or a person must look: say so plainly

export type ConfirmDeps = {
  // null = Stripe has no such session.
  retrieveSession(id: string): Promise<SessionLike | null>;
  apply(session: SessionLike): Promise<ApplyStatus>;
  log(message: string): void;
};

const DONE: ReadonlySet<ApplyStatus> = new Set(["granted", "expert_paid", "already_applied", "created", "updated", "stale", "duplicate_canceled"]);

export async function confirmCheckoutWith(deps: ConfirmDeps, input: { sessionId: string; orgId: string; appId: string }): Promise<ConfirmState> {
  if (!SESSION_ID.test(input.sessionId)) return "not_yours";

  let session: SessionLike | null;
  try {
    session = await deps.retrieveSession(input.sessionId);
  } catch (error) {
    deps.log(`[billing] confirm: could not read the session: ${error instanceof Error ? error.name : "unknown"}`);
    return "error";
  }
  if (!session) return "not_yours";

  // Our own checkout wrote these two ids when it made the session. Anything else is someone else's payment.
  if (session.metadata?.org_id !== input.orgId || session.metadata?.app_id !== input.appId) {
    deps.log(`[billing] confirm: session ${session.id} is not for this workspace and app`);
    return "not_yours";
  }

  let status: ApplyStatus;
  try {
    status = await deps.apply(session);
  } catch (error) {
    deps.log(`[billing] confirm: could not apply ${session.id}: ${error instanceof Error ? error.name : "unknown"}`);
    return "error";
  }
  if (DONE.has(status)) return "confirmed";
  if (status === "waiting") return "waiting";
  // ignored (should not happen: the ids matched), failed, amount_mismatch, duplicate_canceled_no_refund: the webhook or a person finishes it.
  deps.log(`[billing] confirm: ${session.id} ended as ${status}`);
  return "error";
}
