import assert from "node:assert/strict";
import test from "node:test";
import { PLANS, planById } from "../pricing.ts";
import { CATALOG, CATALOG_ITEMS, PRODUCTS } from "./catalog.ts";

const plan = (id: "fix_pack" | "guardian") => {
  const found = PLANS.find((item) => item.id === id);
  assert.ok(found, `plan ${id} exists`);
  return found;
};

test("the Fix Pack price in Stripe is the price on the page", () => {
  assert.equal(CATALOG.fix_pack.unitAmountCents, plan("fix_pack").price.amount * 100);
  assert.equal(CATALOG.fix_pack.mode, "payment");
  assert.equal(plan("fix_pack").price.interval, "once");
});

test("the Guardian monthly price in Stripe is the price on the page", () => {
  assert.equal(CATALOG.guardian_month.unitAmountCents, plan("guardian").price.amount * 100);
  assert.equal(CATALOG.guardian_month.interval, "month");
  assert.equal(plan("guardian").price.interval, "month");
});

test("the yearly price is 10 months: the page promises 2 months free", () => {
  assert.equal(CATALOG.guardian_year.unitAmountCents, CATALOG.guardian_month.unitAmountCents * 10);
  assert.ok(plan("guardian").features.some((line) => line.includes("Annual: 2 months free")));
});

test("lookup keys are unique and versioned, and every entry points at a real plan and product", () => {
  const keys = CATALOG_ITEMS.map((item) => CATALOG[item].lookupKey);
  assert.deepEqual(keys, ["fix_pack_v1", "guardian_month_v1", "guardian_year_v1"]);
  assert.equal(new Set(keys).size, keys.length);
  for (const item of CATALOG_ITEMS) {
    assert.ok(PLANS.some((p) => p.id === CATALOG[item].planId));
    assert.ok(CATALOG[item].product in PRODUCTS);
    assert.equal(CATALOG[item].currency, "usd");
  }
});

test("the yearly price on the page is the yearly price in Stripe", () => {
  assert.equal(planById("guardian")?.yearlyAmount, CATALOG.guardian_year.unitAmountCents / 100);
});

test("the buy buttons lead to /billing/start with their own plan; the free plan does not sell", () => {
  const byId = Object.fromEntries(PLANS.map((p) => [p.id, p.cta.href]));
  assert.equal(byId.fix_pack, "/billing/start?plan=fix_pack");
  assert.equal(byId.guardian, "/billing/start?plan=guardian");
  assert.equal(byId.expert, "/billing/start?plan=expert");
  assert.ok(!byId.free?.startsWith("/billing/"));
});

test("no price is typed into the billing screens: they read src/lib/pricing.ts", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const dir = "src/components/billing";
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".tsx"))) {
    const text = readFileSync(`${dir}/${file}`, "utf8");
    // A dollar sign followed by a digit inside a string or JSX text is a typed price.
    assert.ok(!/\$\d/.test(text.replace(/\$\{/g, "")), `${file} has a typed price`);
  }
});
