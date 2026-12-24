import assert from "node:assert/strict";
import test from "node:test";
import type { ApplyStatus, SessionLike } from "./apply-core.ts";
import { type ConfirmDeps, confirmCheckoutWith, SESSION_ID } from "./confirm-core.ts";

const ORG = "aaaaaaaa-0000-0000-0000-000000000001";
const APP = "a0000000-0000-0000-0000-000000000001";
const ID = "cs_test_a1B2c3D4e5F6g7H8";

const session = (over: Partial<SessionLike> = {}): SessionLike => ({ id: ID, mode: "payment", payment_status: "paid", payment_intent: "pi_1", subscription: null, amount_total: 14900, currency: "usd", metadata: { org_id: ORG, app_id: APP, item: "fix_pack" }, ...over });

function deps(found: SessionLike | null | Error, status: ApplyStatus | Error = "granted") {
  const calls = { retrieve: 0, apply: 0, logs: [] as string[] };
  const value: ConfirmDeps = {
    async retrieveSession() {
      calls.retrieve += 1;
      if (found instanceof Error) throw found;
      return found;
    },
    async apply() {
      calls.apply += 1;
      if (status instanceof Error) throw status;
      return status;
    },
    log: (message) => calls.logs.push(message),
  };
  return { value, calls };
}

const input = { sessionId: ID, orgId: ORG, appId: APP };

test("a paid session of this workspace and app is applied and confirmed", async () => {
  const { value, calls } = deps(session());
  assert.equal(await confirmCheckoutWith(value, input), "confirmed");
  assert.equal(calls.apply, 1);
});

test("a session of ANOTHER workspace is not yours, and is never applied", async () => {
  const { value, calls } = deps(session({ metadata: { org_id: "bbbbbbbb-0000-0000-0000-000000000002", app_id: APP, item: "fix_pack" } }));
  assert.equal(await confirmCheckoutWith(value, input), "not_yours");
  assert.equal(calls.apply, 0);
});

test("a session of another APP in the same workspace is not yours either", async () => {
  const { value, calls } = deps(session({ metadata: { org_id: ORG, app_id: "a0000000-0000-0000-0000-000000000009", item: "fix_pack" } }));
  assert.equal(await confirmCheckoutWith(value, input), "not_yours");
  assert.equal(calls.apply, 0);
});

test("a session without our metadata is not yours", async () => {
  const { value, calls } = deps(session({ metadata: null }));
  assert.equal(await confirmCheckoutWith(value, input), "not_yours");
  assert.equal(calls.apply, 0);
});

test("a malformed id never reaches Stripe", async () => {
  for (const sessionId of ["", "cs_test_", "pi_123", "cs_test_../../x", `cs_test_${"a".repeat(300)}`, "CS_TEST_abcdefgh12"]) {
    const { value, calls } = deps(session());
    assert.equal(await confirmCheckoutWith(value, { ...input, sessionId }), "not_yours");
    assert.equal(calls.retrieve, 0);
  }
  assert.ok(SESSION_ID.test("cs_live_a1B2c3D4e5F6"));
});

test("Stripe has no such session -> not yours", async () => {
  const { value } = deps(null);
  assert.equal(await confirmCheckoutWith(value, input), "not_yours");
});

test("not paid yet (a slow method) -> waiting, so the page asks again", async () => {
  const { value } = deps(session({ payment_status: "unpaid" }), "waiting");
  assert.equal(await confirmCheckoutWith(value, input), "waiting");
});

test("every 'it is on' status is confirmed, including a repeat and a late event", async () => {
  for (const status of ["granted", "expert_paid", "already_applied", "created", "updated", "stale", "duplicate_canceled"] as const) {
    const { value } = deps(session(), status);
    assert.equal(await confirmCheckoutWith(value, input), "confirmed", status);
  }
});

test("a failure to read Stripe, or to apply, is an error (never a quiet success), with only the error name logged", async () => {
  const read = deps(new Error("boom with secret detail"));
  assert.equal(await confirmCheckoutWith(read.value, input), "error");
  const apply = deps(session(), new TypeError("db down with a@b.c"));
  assert.equal(await confirmCheckoutWith(apply.value, input), "error");
  for (const line of [...read.calls.logs, ...apply.calls.logs]) assert.ok(!/secret detail|a@b\.c/.test(line), line);
});

test("amount_mismatch and a failed apply are errors for the person, not 'confirmed'", async () => {
  for (const status of ["amount_mismatch", "failed", "duplicate_canceled_no_refund", "ignored"] as const) {
    const { value } = deps(session(), status);
    assert.equal(await confirmCheckoutWith(value, input), "error", status);
  }
});
