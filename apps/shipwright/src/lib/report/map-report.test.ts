import assert from "node:assert/strict";
import { test } from "node:test";
import { camelizeKeys, mapReport } from "./map-report.ts";

test("renames keys from snake_case to camelCase, at any depth", () => {
  const out = mapReport({ open_total: 2, last_audit: { finished_at: "x", commit_sha: null }, open: [{ rule_id: "a", is_new: true }] });
  assert.deepEqual(out, { openTotal: 2, lastAudit: { finishedAt: "x", commitSha: null }, open: [{ ruleId: "a", isNew: true }] });
});

test("the summary key ai_cost becomes aiCost, but the area VALUE 'ai_cost' stays", () => {
  const out = mapReport({ last_audit: { summary: { areas: { ai_cost: 3 } } }, open: [{ area: "ai_cost" }] });
  assert.deepEqual(out, { lastAudit: { summary: { areas: { aiCost: 3 } } }, open: [{ area: "ai_cost" }] });
});

test("keeps null, numbers and strings as they are", () => {
  assert.equal(camelizeKeys(null), null);
  assert.equal(camelizeKeys(5), 5);
  assert.equal(camelizeKeys("pr_url"), "pr_url");
});
