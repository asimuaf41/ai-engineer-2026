// The fixtures are real Stripe events. These tests keep them honest (the right type, API version and cancel fields) and clean.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { STRIPE_API_VERSION } from "./catalog.ts";
import { scrubEvent } from "./scrub-event.ts";
import { fixture, FIXTURE_NAMES } from "./stripe-fixtures.ts";

// Every JSON file in the folder, so a new fixture is checked even if nobody adds it to a list.
const FOLDER = new URL("../../../tests/fixtures/stripe/", import.meta.url);
const FILES = readdirSync(FOLDER).filter((file) => file.endsWith(".json"));

test("the folder holds exactly the fixtures the tests use", () => {
  assert.deepEqual([...FILES].sort(), FIXTURE_NAMES.map((name) => `${name}.json`).sort());
});

for (const file of FILES) {
  test(`fixture ${file}: a test-mode event of our API version with no personal data or real ids`, () => {
    const text = readFileSync(new URL(file, FOLDER), "utf8");
    const event = JSON.parse(text) as { livemode: boolean; api_version: string };
    assert.equal(event.livemode, false);
    assert.equal(event.api_version, STRIPE_API_VERSION);
    assert.ok(!text.includes("@"), "an email address");
    assert.doesNotMatch(text, /\b(sk|rk|pk|whsec)_[A-Za-z0-9_]{8,}|_secret_[A-Za-z0-9]{8,}/, "a key or client secret");
    assert.doesNotMatch(text, /"(email|name|phone|address|description|comment|client_secret|hosted_invoice_url|last4|fingerprint|presentment_currency)":\s*"/, "personal or typed text");
    for (const id of text.match(/\b(cus|sub|si|in|il|ii|pi|pm|ch|cs|evt|req|acct)_[A-Za-z0-9_-]+/g) ?? []) assert.match(id, /_fixture/, `a real-looking id: ${id}`);
  });
}

test("each fixture is the case its name says", () => {
  const facts = FIXTURE_NAMES.map((name) => {
    const { type, data } = fixture(name);
    return [type, data.object.status, data.object.cancel_at_period_end, data.object.cancel_at !== null];
  });
  assert.deepEqual(facts, [
    ["customer.subscription.created", "active", false, false],
    ["customer.subscription.updated", "active", false, true], // the portal's cancel: cancel_at only
    ["customer.subscription.updated", "active", true, true],
    ["customer.subscription.deleted", "canceled", false, false],
  ]);
});

test("the cleaner removes every kind of personal data", () => {
  const personal = ["email", "customer_email", "receipt_email", "name", "customer_name", "phone", "address", "shipping", "billing_details", "customer_details", "description", "comment", "client_secret", "hosted_invoice_url", "invoice_pdf", "receipt_url", "account_name", "last4", "fingerprint", "presentment_details", "presentment_currency", "idempotency_key"];
  const input = Object.fromEntries(personal.map((key) => [key, "private-value"]));
  assert.deepEqual(scrubEvent(input, "case"), Object.fromEntries(personal.map((key) => [key, null])));
});

test("the cleaner renames real ids, checkout sessions and accounts included, and keeps the links between them", () => {
  const cleaned = scrubEvent(
    {
      id: "evt_1ABCDEFGH",
      session: "cs_test_a1B2c3D4e5F6g7H8",
      account: "acct_1ABCDEFGH",
      data: { object: { id: "sub_1ABCDEFGH", customer: "cus_ABCDEFGH1", url: "/v1/items?subscription=sub_1ABCDEFGH", metadata: { org_id: "real-org", app_id: "real-app" }, cancel_at: 5 } },
    },
    "case",
  );
  assert.deepEqual(cleaned, {
    id: "evt_fixture_case",
    session: "cs_test_fixture1",
    account: "acct_fixture1",
    data: {
      object: {
        id: "sub_fixture1",
        customer: "cus_fixture1",
        url: "/v1/items?subscription=sub_fixture1",
        metadata: { org_id: "aaaaaaaa-0000-4000-8000-0000000000f1", app_id: "a0000000-0000-4000-8000-0000000000f1" },
        cancel_at: 5,
      },
    },
  });
});
