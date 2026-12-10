// Three checks that run on the PATCHED files, in memory, before a human ever sees the fix. We never run the founder's code.
//
//   applies    the edits apply cleanly (every "find" matches exactly once, no file is created twice)
//   parses     every changed JS/TS file still parses (oxc-parser, 0 errors)
//   ruleRerun  the Day 16 rules run again on the patched files: the finding's fingerprint must be gone.
//              "n/a" when there is no rule that sees it (an AI fix for something only the AI found): a human has to check it.
import { createHash } from "node:crypto";
import { parseSync } from "oxc-parser";
import { runRules } from "../audit/rules/index.ts";
import type { AuditChunkRow, CodeFileRow, RuleInputs } from "../audit/rules/types.ts";
import { chunkFile } from "../code-index/chunk.ts";
import { mapFile } from "../code-index/code-map.ts";
import { judgeAiLimit } from "./ai-limit.ts";
import { applyEdits, isApplyError } from "./apply.ts";
import type { FixEdit, RuleRerun } from "./types.ts";

// `introduced`: the rules see a problem in the patched files that was not there before.
export type FixCheckResult = { applies: boolean; parses: boolean; ruleRerun: RuleRerun; introduced: boolean; problems: string[] };

const SOURCE = /\.(?:tsx?|jsx?|mjs|cjs)$/i;

function fileRow(path: string, text: string): CodeFileRow {
  const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
  const migration = path.startsWith("supabase/migrations/") && extension === "sql";
  return {
    path,
    language: extension,
    kind: migration ? "migration" : "other",
    sizeBytes: text.length,
    sha256: createHash("sha256").update(text).digest("hex"),
    symbols: [],
    imports: [],
    envVars: [],
    isClient: false,
    redactions: 0,
  };
}

// The inputs the rules read, with the patched files in place of the old ones (or added, for a new file).
// Code files are mapped and cut into chunks exactly like the indexer does it: a code rule needs to see the imports, and a finding's
// fingerprint holds the function name. Anything simpler would make an unfixed problem look "gone".
function patchedInputs(base: RuleInputs, changed: ReadonlyMap<string, string>): RuleInputs {
  const files = base.files.filter((file) => !changed.has(file.path));
  const chunksByPath = new Map(base.chunksByPath);
  for (const [path, text] of changed) {
    if (SOURCE.test(path)) {
      const file = { path, text, sizeBytes: Buffer.byteLength(text, "utf8") };
      const info = mapFile(file);
      files.push(info);
      chunksByPath.set(path, chunkFile(file, info));
    } else {
      files.push(fileRow(path, text));
      const chunk: AuditChunkRow = { path, symbol: null, startLine: 1, endLine: text.split("\n").length, content: text };
      chunksByPath.set(path, [chunk]);
    }
  }
  return { files, chunksByPath };
}

// The old text of the files the patch changes (a created file has none).
const onlyChanged = (original: ReadonlyMap<string, string>, changed: ReadonlyMap<string, string>) =>
  new Map([...original].filter(([path]) => changed.has(path)));

export function runFixChecks(input: {
  edits: readonly FixEdit[];
  original: ReadonlyMap<string, string>; // the files the edits read
  ruleInputs: RuleInputs; // everything the rules need (at least all migrations) at the scanned commit
  resolves: readonly string[]; // fingerprints that must be gone afterwards; empty = no rule to run
}): FixCheckResult {
  const applied = applyEdits(input.original, input.edits);
  if (isApplyError(applied)) return { applies: false, parses: false, ruleRerun: "n/a", introduced: false, problems: [applied.error] };

  const problems: string[] = [];
  let parses = true;
  for (const [path, text] of applied.files) {
    if (!SOURCE.test(path)) continue;
    const result = parseSync(path, text, /\.(?:jsx?|mjs|cjs)$/i.test(path) ? { lang: "jsx" } : {});
    if (result.errors.length > 0) {
      parses = false;
      problems.push(`"${path}" would not parse after the change.`);
    }
  }

  let ruleRerun: RuleRerun = "n/a";
  let introduced = false;
  // A file that does not parse shows the rules nothing, so "the finding is gone" would mean nothing.
  if (parses) {
    // The same rules, on the same files, before and after. If they can't see the problem BEFORE the patch (an AI-only finding, or
    // chunks we did not load), "not there afterwards" would prove nothing, so it stays "n/a".
    const before = runRules(patchedInputs(input.ruleInputs, onlyChanged(input.original, applied.files)));
    const after = runRules(patchedInputs(input.ruleInputs, applied.files));
    const had = new Set(before.map((finding) => finding.fingerprint));
    introduced = after.some((finding) => !had.has(finding.fingerprint));
    if (introduced) problems.push("The change creates a new problem that our checks can see.");

    const targets = before.filter((finding) => input.resolves.includes(finding.fingerprint));
    if (targets.length > 0) {
      const left = new Set(after.map((finding) => finding.fingerprint));
      ruleRerun = targets.some((finding) => left.has(finding.fingerprint)) ? "still_there" : "gone";
      // The AI cost rule is easy to blind (a spread, a renamed import), so its silence alone is not enough.
      if (ruleRerun === "gone") {
        for (const target of targets.filter((finding) => finding.rule_id === "ai.no_max_tokens")) {
          const verdict = judgeAiLimit(target.file_path, input.original.get(target.file_path) ?? "", applied.files.get(target.file_path) ?? "");
          if (verdict !== "gone") ruleRerun = verdict;
        }
      }
      if (ruleRerun === "still_there") problems.push("The problem is still there after the change.");
    }
  }
  return { applies: true, parses, ruleRerun, introduced, problems };
}
