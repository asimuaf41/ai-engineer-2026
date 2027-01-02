// pnpm --filter shipwright eval:rules:update
// Rewrites baselines/rules.json with what the rules find today. Commit it on purpose, when a rule got better.
import { mkdirSync, writeFileSync } from "node:fs";
import { BASELINE_FILE, currentRulesResult } from "./rules-gate.ts";

const current = currentRulesResult();
mkdirSync(new URL("./", BASELINE_FILE), { recursive: true });
writeFileSync(BASELINE_FILE, `${JSON.stringify(current, null, 2)}\n`);
console.log(`Wrote evals/audit/baselines/rules.json (golden set ${current.version}):`);
console.table(current.perRepo);
