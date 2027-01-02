// The free gate CI runs on every pull request: the plain-code RULES on the golden fixtures, compared with the numbers in
// baselines/rules.json. No database, no AI, no network.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { fixtureRuleFindings } from "./fixtures.ts";
import { loadGoldenSet } from "./golden.ts";
import { scoreAudit } from "./score.ts";

export const BASELINE_FILE = new URL("./baselines/rules.json", import.meta.url);

const count = z.number().int().min(0);
const BaselineSchema = z.strictObject({ version: z.string(), perRepo: z.record(z.string(), z.strictObject({ tp: count, fp: count, fn: count, decoys: count })) });
export type RulesBaseline = z.infer<typeof BaselineSchema>;

export function currentRulesResult(): RulesBaseline {
  const set = loadGoldenSet();
  const perRepo: RulesBaseline["perRepo"] = {};
  for (const { repo, key } of set.repos) {
    // Only the "rules" source: the other sources are the AI agents', and no agent runs here.
    const rules = scoreAudit(key, fixtureRuleFindings(repo)).find((score) => score.source === "rules")!;
    perRepo[repo] = { tp: rules.tp, fp: rules.fp, fn: rules.fn, decoys: rules.decoys_flagged };
  }
  return { version: set.version, perRepo };
}

export const readRulesBaseline = (): RulesBaseline => BaselineSchema.parse(JSON.parse(readFileSync(BASELINE_FILE, "utf8")));

// Why the gate fails. Empty = it passes. Better numbers pass too (rewrite the baseline to keep them).
export function gateProblems(baseline: RulesBaseline, current: RulesBaseline): string[] {
  if (baseline.version !== current.version) return [`The golden set is ${current.version}, the baseline is ${baseline.version}. Run eval:rules:update and commit it.`];
  const problems: string[] = [];
  for (const repo of new Set([...Object.keys(baseline.perRepo), ...Object.keys(current.perRepo)])) {
    const before = baseline.perRepo[repo];
    const now = current.perRepo[repo];
    if (!before || !now) {
      problems.push(`${repo}: ${before ? "in the baseline but not run" : "not in the baseline"}.`);
      continue;
    }
    if (now.tp < before.tp) problems.push(`${repo}: found fewer real problems (tp ${before.tp} -> ${now.tp}).`);
    if (now.fp > before.fp) problems.push(`${repo}: more false alarms (fp ${before.fp} -> ${now.fp}).`);
    if (now.decoys > before.decoys) problems.push(`${repo}: more decoys flagged (${before.decoys} -> ${now.decoys}).`);
  }
  return problems;
}
