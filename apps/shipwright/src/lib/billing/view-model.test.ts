import assert from "node:assert/strict";
import test from "node:test";
import type { AppBilling } from "./billing.ts";
import { billingState, billingView, canPayExpert, messagePreview, type ExpertRow } from "./view-model.ts";

const FREE: AppBilling = { plan: "free", fixesAllowed: false, guardian: null, fixPack: null, audit: { blockedReason: null, nextFreeAuditAt: null } };
const PACK: AppBilling = { ...FREE, plan: "fix_pack", fixesAllowed: true, fixPack: { endsAt: "2027-01-18T00:00:00Z" } };
const GUARDIAN: AppBilling = { ...FREE, plan: "guardian", fixesAllowed: true, guardian: { status: "active", periodEnd: "2027-01-19T00:00:00Z", cancelAtPeriodEnd: false } };
const CANCELING: AppBilling = { ...GUARDIAN, guardian: { status: "active", periodEnd: "2027-01-19T00:00:00Z", cancelAtPeriodEnd: true } };
const PAST_DUE: AppBilling = { ...GUARDIAN, guardian: { status: "past_due", periodEnd: "2027-01-19T00:00:00Z", cancelAtPeriodEnd: false } };

test("a disputed Fix Pack: paused, no second purchase, Guardian still offered", () => {
  const view = billingView({ ...FREE, fixPackDisputed: true }, true);
  assert.equal(view.state, "fix_pack_disputed");
  assert.equal(view.title, "Fix Pack · Paused");
  assert.deepEqual(view.options, { fixPack: false, guardian: true });
  assert.equal(view.banner?.tone, "warning");
  assert.equal(view.features.find((f) => f.label === "Fix pull requests")?.on, false);
  assert.ok(view.features.some((f) => f.label.startsWith("1 audit every")));
  assert.equal(billingView({ ...FREE, fixPackDisputed: true }, false).banner?.tone, "warning");
  // Guardian wins: it works, so nothing is paused for this app.
  assert.equal(billingState({ ...GUARDIAN, fixPackDisputed: true }), "guardian_active");
});

test("the state comes from the guardian and the pack, in that order", () => {
  assert.equal(billingState(FREE), "free");
  assert.equal(billingState(PACK), "fix_pack");
  assert.equal(billingState(GUARDIAN), "guardian_active");
  assert.equal(billingState(CANCELING), "guardian_canceling");
  assert.equal(billingState(PAST_DUE), "past_due");
  // Guardian wins when an app has both.
  assert.equal(billingState({ ...GUARDIAN, fixPack: { endsAt: "2027-01-18T00:00:00Z" } }), "guardian_active");
});

test("free: fixes locked, both options, the next free audit date, no manage button", () => {
  const view = billingView({ ...FREE, audit: { blockedReason: "free_limit", nextFreeAuditAt: "2026-12-29T09:00:00Z" } }, true);
  assert.equal(view.title, "Free scan");
  assert.deepEqual(view.options, { fixPack: true, guardian: true });
  assert.equal(view.canManage, false);
  assert.equal(view.features.find((f) => f.label === "Fix pull requests")?.on, false);
  assert.deepEqual(view.nextAudit, { text: "Next free audit", dateIso: "2026-12-29T09:00:00Z" });
  assert.equal(view.banner, null);
});

test("free with no limit hit says the audit can run now", () => {
  assert.equal(billingView(FREE, true).nextAudit.text, "You can run an audit now.");
});

test("fix pack: unlocked until the end date, only Guardian is offered", () => {
  const view = billingView(PACK, true);
  assert.deepEqual(view.status, { text: "Fixes unlocked until", dateIso: "2027-01-18T00:00:00Z" });
  assert.deepEqual(view.options, { fixPack: false, guardian: true });
  assert.equal(view.canManage, false); // a one-time payment has nothing to manage
  assert.equal(view.features.find((f) => f.label === "Fix pull requests")?.on, true);
});

test("guardian active: renews on the date, nothing to buy, can manage", () => {
  const view = billingView(GUARDIAN, true);
  assert.equal(view.title, "Guardian · Active");
  assert.deepEqual(view.status, { text: "Renews", dateIso: "2027-01-19T00:00:00Z" });
  assert.deepEqual(view.options, { fixPack: false, guardian: false });
  assert.equal(view.canManage, true);
  assert.equal(view.banner, null);
});

test("guardian canceling: an info banner with the end date and how to resume", () => {
  const view = billingView(CANCELING, true);
  assert.equal(view.banner?.tone, "info");
  assert.deepEqual(view.banner?.line, { text: "Ends", dateIso: "2027-01-19T00:00:00Z", after: ". You can resume in Manage billing." });
  assert.equal(view.canManage, true);
});

test("past due: an amber warning, Manage billing is the way out, fixes stay on", () => {
  const view = billingView(PAST_DUE, true);
  assert.equal(view.banner?.tone, "warning");
  assert.match(view.banner?.line.text ?? "", /Update your card to keep Guardian/);
  assert.equal(view.canManage, true);
  assert.equal(view.features.find((f) => f.label === "Fix pull requests")?.on, true);
});

test("member: sees the plan, no buy buttons, no manage button, 'Ask an admin to upgrade'", () => {
  for (const billing of [FREE, PACK, GUARDIAN, CANCELING, PAST_DUE]) {
    const view = billingView(billing, false);
    assert.deepEqual(view.options, { fixPack: false, guardian: false });
    assert.equal(view.canManage, false);
    assert.equal(view.memberNote, "Ask an admin to upgrade.");
  }
  assert.equal(billingView(GUARDIAN, true).memberNote, null);
});

test("the words about audits come from pricing.ts", () => {
  assert.ok(billingView(FREE, true).features.some((f) => f.label === "1 audit every 7 days"));
  assert.ok(billingView(GUARDIAN, true).features.some((f) => f.label === "20 audits a day"));
});

const ROW: ExpertRow = { id: "r1", message: "Please fix my sign-in", status: "quoted", quoteCents: 49900, quoteNote: "Includes a test", paidAt: null, createdAt: "2026-12-20T00:00:00Z" };

test("an Expert quote can be paid only while quoted, priced and unpaid", () => {
  assert.equal(canPayExpert(ROW), true);
  assert.equal(canPayExpert({ ...ROW, status: "new", quoteCents: null }), false);
  assert.equal(canPayExpert({ ...ROW, paidAt: "2026-12-21T00:00:00Z", status: "accepted" }), false);
  assert.equal(canPayExpert({ ...ROW, quoteCents: null }), false);
});

test("messagePreview cuts long text and keeps short text", () => {
  assert.equal(messagePreview("short"), "short");
  assert.equal(messagePreview("x".repeat(200), 10), `${"x".repeat(10)}…`);
});

test("unpaid: no access, but an admin still gets Manage billing", () => {
  assert.equal(billingView({ ...FREE, unpaid: true }, true).canManage, true);
  assert.equal(billingView({ ...FREE, unpaid: true }, false).canManage, false);
});
