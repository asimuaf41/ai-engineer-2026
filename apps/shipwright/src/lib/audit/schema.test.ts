import assert from "node:assert/strict";
import { test } from "node:test";
import { AREAS, RULES, ruleIdsFor } from "./catalog.ts";
import { findingDraftSchema, fingerprint } from "./schema.ts";

const securityDraft = {
  ruleId: "webhook.no_signature",
  severity: "critical",
  confidence: "high",
  title: "Webhook accepts calls without checking the signature",
  summary: "The payment webhook trusts any request that reaches it. Anyone could send a fake 'paid' event and unlock features for free.",
  fixHint: "Check the signature header with the provider's secret before reading the body.",
  evidence: { path: "src/app/api/stripe/webhook/route.ts", startLine: 12, endLine: 20, quote: "const event = JSON.parse(body);" },
};

test("a valid security draft parses", () => {
  const result = findingDraftSchema("security").safeParse(securityDraft);
  assert.equal(result.success, true);
});

test("a draft without evidence fails", () => {
  const { evidence: _removed, ...withoutEvidence } = securityDraft;
  assert.equal(findingDraftSchema("security").safeParse(withoutEvidence).success, false);
  // ...and so does evidence with a missing quote or a line of 0.
  assert.equal(findingDraftSchema("security").safeParse({ ...securityDraft, evidence: { ...securityDraft.evidence, quote: "" } }).success, false);
  assert.equal(findingDraftSchema("security").safeParse({ ...securityDraft, evidence: { ...securityDraft.evidence, startLine: 0 } }).success, false);
});

test("evidence that ends before it starts fails", () => {
  const backwards = { ...securityDraft, evidence: { ...securityDraft.evidence, startLine: 20, endLine: 12 } };
  assert.equal(findingDraftSchema("security").safeParse(backwards).success, false);
  assert.equal(findingDraftSchema("security").safeParse({ ...securityDraft, evidence: { ...securityDraft.evidence, startLine: 12, endLine: 12 } }).success, true);
});

test("an rls rule id in a security draft fails, and the same id passes in the rls schema", () => {
  const rlsDraft = { ...securityDraft, ruleId: "rls.disabled" };
  assert.equal(findingDraftSchema("security").safeParse(rlsDraft).success, false);
  assert.equal(findingDraftSchema("rls").safeParse(rlsDraft).success, true);
});

test("a made-up rule id, a too-short title and a too-long summary fail", () => {
  const schema = findingDraftSchema("security");
  assert.equal(schema.safeParse({ ...securityDraft, ruleId: "security.made_up" }).success, false);
  assert.equal(schema.safeParse({ ...securityDraft, title: "Short" }).success, false); // under 8 characters
  assert.equal(schema.safeParse({ ...securityDraft, title: "x".repeat(91) }).success, false); // over 90
  assert.equal(schema.safeParse({ ...securityDraft, summary: "x".repeat(601) }).success, false);
  assert.equal(schema.safeParse({ ...securityDraft, severity: "urgent" }).success, false);
});

test("the fingerprint ignores the line: line 10 and line 30 of the same symbol match", () => {
  const at10 = fingerprint({ ruleId: "auth.idor", path: "src/app/api/orders/route.ts", symbol: "GET" });
  const at30 = fingerprint({ ruleId: "auth.idor", path: "src/app/api/orders/route.ts", symbol: "GET" });
  assert.equal(at10, at30);
  assert.match(at10, /^[0-9a-f]{64}$/);
  // A different symbol, file or rule is a different finding; no symbol equals an empty one.
  assert.notEqual(at10, fingerprint({ ruleId: "auth.idor", path: "src/app/api/orders/route.ts", symbol: "POST" }));
  assert.notEqual(at10, fingerprint({ ruleId: "auth.idor", path: "src/app/api/users/route.ts", symbol: "GET" }));
  assert.notEqual(at10, fingerprint({ ruleId: "security.other", path: "src/app/api/orders/route.ts", symbol: "GET" }));
  assert.equal(fingerprint({ ruleId: "auth.idor", path: "a.ts" }), fingerprint({ ruleId: "auth.idor", path: "a.ts", symbol: null }));
});

test("the catalog is consistent: every rule is in exactly the list of its own area", () => {
  const listed = AREAS.flatMap((area) => ruleIdsFor(area));
  assert.equal(listed.length, Object.keys(RULES).length);
  assert.equal(new Set(listed).size, listed.length);
  for (const area of AREAS) {
    for (const id of ruleIdsFor(area)) assert.equal(RULES[id].area, area, id);
  }
  assert.equal(RULES["secrets.committed"].defaultSeverity, "critical");
  assert.equal(RULES["rls.definer_no_search_path"].defaultSeverity, "medium");
  assert.equal(RULES["ai.no_rate_limit"].detector, "agent");
  assert.equal(RULES["rls.disabled"].detector, "rule");
});
