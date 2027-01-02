// Compares the findings of one audit with one golden answer key, and counts per SOURCE (who found it: the plain rules, or one
// of the agents). Pure: no database, no network, no files. The counts have the column names of the eval_cases table.
//
//   tp  expected and found        fp  found but not expected (a false alarm)        fn  expected but missed
//   decoys_flagged  reported something the key says is correct (also counted in fp)
import { RULES, type RuleId } from "../../src/lib/audit/catalog.ts";
import { clean, normalizePath } from "../../src/lib/audit/eval-core.ts";
import type { GoldenKey } from "./golden.ts";

export const SOURCES = ["rules", "security", "rls", "performance", "ai_cost"] as const;
export type Source = (typeof SOURCES)[number];

export type ScoredFinding = { ruleId: string; path: string; detector: "rule" | "agent"; severity: string };
export type SourceScore = { source: Source; tp: number; fp: number; fn: number; decoys_flagged: number; details: string[] };

export const MAX_DETAILS = 30;
// The details column is limited to 16 KB, and paths come from a repository.
const MAX_DETAIL_LENGTH = 150;

const pairOf = (ruleId: string, path: string) => `${ruleId}\u0000${path}`;

// The sign-in settings agent has no source of its own. Its false alarms still count (under security): hiding them would flatter
// the score. Its expected items are kept out of the keys (golden.ts refuses them).
function sourceOf(ruleId: RuleId, detector: "rule" | "agent"): Source {
  if (detector === "rule") return "rules";
  const area = RULES[ruleId].area;
  return area === "supabase_config" ? "security" : area;
}

const known = (ruleId: string): ruleId is RuleId => Object.hasOwn(RULES, ruleId);

export function scoreAudit(key: GoldenKey, findings: readonly ScoredFinding[]): SourceScore[] {
  // The same rule on the same file counts once. The rule's finding wins over the agent's.
  const unique = new Map<string, { ruleId: RuleId; path: string; detector: "rule" | "agent" }>();
  for (const finding of findings) {
    if (!known(finding.ruleId)) throw new Error(`Unknown rule id in a finding: ${clean(finding.ruleId).slice(0, 80)}`);
    const path = normalizePath(finding.path);
    const pair = pairOf(finding.ruleId, path);
    if (!unique.has(pair) || finding.detector === "rule") unique.set(pair, { ruleId: finding.ruleId, path, detector: finding.detector });
  }

  const scores = new Map(SOURCES.map((source) => [source, { source, tp: 0, fp: 0, fn: 0, decoys_flagged: 0, decoys: [] as string[], misses: [] as string[], alarms: [] as string[] }]));
  const score = (source: Source) => scores.get(source)!;
  const line = (text: string) => clean(text).slice(0, MAX_DETAIL_LENGTH);

  const expected = new Set(key.expected.map((item) => pairOf(item.ruleId, item.path)));
  const acceptable = new Set(key.alsoAcceptable.map((item) => pairOf(item.ruleId, item.path)));
  const found = new Set<string>();

  for (const [pair, finding] of unique) {
    const mine = score(sourceOf(finding.ruleId, finding.detector));
    if (key.mustNotFlag.some((decoy) => decoy.path === finding.path && (decoy.ruleId === undefined || decoy.ruleId === finding.ruleId))) {
      mine.fp += 1;
      mine.decoys_flagged += 1;
      mine.decoys.push(line(`Decoy flagged: ${finding.ruleId} in ${finding.path} (the key says this is correct)`));
    } else if (expected.has(pair)) {
      mine.tp += 1;
      found.add(pair);
    } else if (!acceptable.has(pair)) {
      mine.fp += 1;
      mine.alarms.push(line(`False alarm: ${finding.ruleId} in ${finding.path}`));
    }
  }

  // A miss belongs to whoever SHOULD have found it (a hit belongs to whoever did).
  for (const item of key.expected) {
    if (found.has(pairOf(item.ruleId, item.path))) continue;
    const mine = score(sourceOf(item.ruleId, item.detector));
    mine.fn += 1;
    mine.misses.push(line(`Missed: ${item.ruleId} in ${item.path}`));
  }

  return [...scores.values()].map(({ decoys, misses, alarms, ...counts }) => {
    const all = [...decoys, ...misses, ...alarms]; // the worst first, so a cut list keeps them
    const details = all.length <= MAX_DETAILS ? all : [...all.slice(0, MAX_DETAILS - 1), `...and ${all.length - MAX_DETAILS + 1} more`];
    return { ...counts, details };
  });
}
