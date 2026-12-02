import assert from "node:assert/strict";
import { test } from "node:test";
import { finding } from "./test-findings.ts";
import { AUDIT_BUDGET_USD, AUDIT_CONCURRENCY, mergeFindings, runPool } from "./merge.ts";

test("limits: the numbers from the brief", () => {
  assert.equal(AUDIT_CONCURRENCY, 4);
  assert.equal(AUDIT_BUDGET_USD, 2.5);
});

test("merge: two agent findings with the same fingerprint become one, the more severe one", () => {
  const result = mergeFindings([], [finding({ severity: "medium" }), finding({ severity: "critical" })]);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0]?.severity, "critical");
  assert.equal(result.droppedAgentFindings, 1);
});

test("merge: same severity, the more confident one is kept", () => {
  const result = mergeFindings([], [finding({ confidence: "low", fix_hint: "low one" }), finding({ confidence: "high", fix_hint: "high one" })]);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0]?.fix_hint, "high one");
});

test("merge: a full tie keeps the first one seen", () => {
  const result = mergeFindings([], [finding({ fix_hint: "first" }), finding({ fix_hint: "second" })]);
  assert.equal(result.findings[0]?.fix_hint, "first");
});

test("merge: a rule finding beats an agent finding on the same rule id and file, even when the agent is more severe", () => {
  const rule = finding({ rule_id: "secrets.committed", detector: "rule", severity: "medium", symbol: null, line: 3 });
  const agent = finding({ rule_id: "secrets.committed", detector: "agent", severity: "critical", symbol: "other", line: 40 });
  const result = mergeFindings([rule], [agent]);
  assert.deepEqual(result.findings.map((f) => [f.detector, f.severity]), [["rule", "medium"]]);
  assert.equal(result.agentFindings.length, 0);
  assert.equal(result.droppedAgentFindings, 1);
});

test("merge: the same rule id on ANOTHER file is a different problem and stays", () => {
  const rule = finding({ rule_id: "secrets.committed", detector: "rule", file_path: "src/a.ts" });
  const agent = finding({ rule_id: "secrets.committed", detector: "agent", file_path: "src/b.ts" });
  const result = mergeFindings([rule], [agent]);
  assert.equal(result.findings.length, 2);
  assert.deepEqual(result.agentFindings.map((f) => f.file_path), ["src/b.ts"]);
});

test("merge: another rule id in the same file stays", () => {
  const rule = finding({ rule_id: "secrets.committed", detector: "rule" });
  const agent = finding({ rule_id: "auth.idor", detector: "agent" });
  assert.equal(mergeFindings([rule], [agent]).findings.length, 2);
});

test("merge: duplicates inside the rule findings are merged too", () => {
  const result = mergeFindings([finding({ detector: "rule", severity: "low" }), finding({ detector: "rule", severity: "high" })], []);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0]?.severity, "high");
  assert.equal(result.droppedAgentFindings, 0);
});

test("merge: worst first, then by area, file and line (the same order every time)", () => {
  const list = [
    finding({ severity: "low", file_path: "a.ts", rule_id: "auth.idor" }),
    finding({ severity: "critical", file_path: "z.ts", rule_id: "webhook.no_signature" }),
    finding({ severity: "critical", file_path: "b.ts", rule_id: "webhook.no_signature" }),
    finding({ severity: "high", file_path: "c.ts", rule_id: "auth.route_unprotected" }),
  ];
  const forward = mergeFindings([], list).findings.map((f) => f.file_path);
  const backward = mergeFindings([], [...list].reverse()).findings.map((f) => f.file_path);
  assert.deepEqual(forward, ["b.ts", "z.ts", "c.ts", "a.ts"]);
  assert.deepEqual(backward, forward);
});

test("merge: nothing in, nothing out", () => {
  assert.deepEqual(mergeFindings([], []), { findings: [], agentFindings: [], droppedAgentFindings: 0 });
});

test("pool: never more than the limit at the same time, and every job runs once, results in order", async () => {
  let running = 0;
  let peak = 0;
  const jobs = Array.from({ length: 10 }, (_, i) => async () => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running -= 1;
    return i;
  });
  const results = await runPool(jobs, 4);
  assert.equal(peak, 4);
  assert.deepEqual(results.map((r) => (r.status === "fulfilled" ? r.value : -1)), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test("pool: a job that throws does not stop the others", async () => {
  const results = await runPool([async () => 1, async () => Promise.reject(new Error("boom")), async () => 3], 2);
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected", "fulfilled"]);
});

test("pool: no jobs is fine", async () => {
  assert.deepEqual(await runPool([], 4), []);
});
