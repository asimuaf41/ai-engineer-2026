import assert from "node:assert/strict";
import test from "node:test";
import { billingHref, parseStartPlan, startDestination, type StartApp } from "./start-core.ts";

const A: StartApp = { orgSlug: "acme-x7k2", appId: "a0000000-0000-0000-0000-000000000001", name: "acme/crm" };
const B: StartApp = { orgSlug: "acme-x7k2", appId: "a0000000-0000-0000-0000-000000000003", name: "acme/blog" };

test("only our three plans are accepted from the address", () => {
  assert.equal(parseStartPlan("fix_pack"), "fix_pack");
  assert.equal(parseStartPlan(["guardian", "x"]), "guardian");
  for (const bad of [undefined, "", "free", "Guardian", "guardian ", "../x", "expert; drop"]) assert.equal(parseStartPlan(bad), null, String(bad));
});

test("one app: straight to its billing page, at the spot for the plan", () => {
  assert.deepEqual(startDestination("fix_pack", [A]), { kind: "redirect", href: "/o/acme-x7k2/apps/a0000000-0000-0000-0000-000000000001/billing#fix-pack" });
  assert.equal(billingHref(A, "expert"), "/o/acme-x7k2/apps/a0000000-0000-0000-0000-000000000001/billing#expert");
  assert.equal(billingHref(A, "guardian").endsWith("#guardian"), true);
});

test("several apps: the person picks; none: connect one first", () => {
  assert.deepEqual(startDestination("guardian", [A, B]), { kind: "pick", apps: [A, B] });
  assert.deepEqual(startDestination("guardian", []), { kind: "no_apps" });
});
