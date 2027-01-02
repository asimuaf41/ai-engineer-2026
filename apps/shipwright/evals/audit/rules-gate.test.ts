import assert from "node:assert/strict";
import { test } from "node:test";
import { currentRulesResult, gateProblems, readRulesBaseline, type RulesBaseline } from "./rules-gate.ts";

test("rules gate: the rules are no worse than the committed baseline", () => {
  const current = currentRulesResult();
  console.log(`\n${Object.entries(current.perRepo).map(([repo, n]) => `  ${repo.padEnd(12)} tp ${n.tp}  fp ${n.fp}  fn ${n.fn}  decoys ${n.decoys}`).join("\n")}\n`);
  assert.deepEqual(gateProblems(readRulesBaseline(), current), []);
});

const base: RulesBaseline = { version: "g2", perRepo: { app: { tp: 3, fp: 1, fn: 1, decoys: 0 } } };
const withNumbers = (numbers: Partial<RulesBaseline["perRepo"][string]>): RulesBaseline => ({ version: "g2", perRepo: { app: { ...base.perRepo.app!, ...numbers } } });

test("rules gate: a dropped tp, a new false alarm and a new decoy each fail", () => {
  assert.match(gateProblems(base, withNumbers({ tp: 2 }))[0]!, /fewer real problems/);
  assert.match(gateProblems(base, withNumbers({ fp: 2 }))[0]!, /more false alarms/);
  assert.match(gateProblems(base, withNumbers({ decoys: 1 }))[0]!, /more decoys/);
});

test("rules gate: equal or better passes; another version or a missing repo fails", () => {
  assert.deepEqual(gateProblems(base, base), []);
  assert.deepEqual(gateProblems(base, withNumbers({ tp: 4, fp: 0, fn: 0 })), []);
  assert.equal(gateProblems(base, { ...base, version: "g3" }).length, 1);
  assert.equal(gateProblems(base, { version: "g2", perRepo: {} }).length, 1);
});
