// The golden set: the practice repos we audit again and again, each with its answer key (evals/audit/golden/).
// This file reads and checks the keys. A typo in a key would quietly change every score, so a wrong file stops with an error.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { RULES, type RuleId } from "../../src/lib/audit/catalog.ts";
import { normalizePath } from "../../src/lib/audit/eval-core.ts";

const ruleId = z.custom<RuleId>((value) => typeof value === "string" && Object.hasOwn(RULES, value), "unknown rule id (see src/lib/audit/catalog.ts)");
const path = z.string().min(1).transform(normalizePath);

// strict everywhere: a misspelled field ("mustNotFLag", "ruleid") must not be dropped and silently change the scores.
const KeySchema = z
  .strictObject({
    _note: z.string().optional(),
    repo: z.string().optional(),
    expected: z
      .array(z.strictObject({ id: z.number().int().positive(), ruleId, path, detector: z.enum(["rule", "agent"]), severity: z.enum(["critical", "high", "medium", "low"]), symbol: z.string().optional(), note: z.string().optional() }))
      .min(1, "the key needs at least one expected item"),
    alsoAcceptable: z.array(z.strictObject({ ruleId, path })).default([]),
    // With a ruleId, only that rule on that file is a decoy. Without one, any finding on the file is.
    mustNotFlag: z.array(z.strictObject({ path, ruleId: ruleId.optional(), why: z.string().optional() })).default([]),
  })
  .superRefine((key, ctx) => {
    const problem = (message: string) => ctx.addIssue({ code: "custom", message });
    const ids = new Set<number>();
    const pairs = new Set<string>();
    for (const item of key.expected) {
      const pair = `${item.ruleId} · ${item.path}`;
      if (ids.has(item.id) || pairs.has(pair)) problem(`duplicate expected item (id ${item.id}, ${pair})`);
      // The eval saves scores per source, and there is no source for the sign-in settings agent (see score.ts).
      if (RULES[item.ruleId].area === "supabase_config") problem(`${pair} can't be scored: put it in alsoAcceptable`);
      ids.add(item.id);
      pairs.add(pair);
    }
    for (const item of [...key.expected, ...key.alsoAcceptable]) {
      if (key.mustNotFlag.some((decoy) => decoy.path === item.path && (decoy.ruleId === undefined || decoy.ruleId === item.ruleId))) {
        problem(`${item.ruleId} · ${item.path} is both allowed and in mustNotFlag`);
      }
    }
  });

const SetSchema = z.object({
  version: z.string().min(1),
  repos: z
    .array(z.object({ repo: z.string().regex(/^[a-z0-9][a-z0-9-]{1,60}$/), github: z.string().regex(/^[\w.-]+\/[\w.-]+$/), key: z.string().regex(/^[\w.-]+\.json$/), tests: z.string() }))
    .min(1),
});

export type GoldenKey = z.infer<typeof KeySchema>;
export type GoldenRepo = { repo: string; github: string; tests: string; key: GoldenKey };
export type GoldenSet = { version: string; repos: GoldenRepo[] };

// Its message names the file and the field, and is safe to print.
export class GoldenSetError extends Error {}

function check<T>(schema: z.ZodType<T>, json: unknown, name: string): T {
  const parsed = schema.safeParse(json);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue?.path.length ? ` at ${issue.path.join(".")}` : "";
  throw new GoldenSetError(`${name} is not valid${where}: ${issue?.message ?? "unknown problem"}`);
}

export function parseGoldenKey(json: unknown, name = "The answer key"): GoldenKey {
  return check(KeySchema, json, name);
}

export function loadGoldenSet(directory: URL = new URL("./golden/", import.meta.url)): GoldenSet {
  const read = (file: string): unknown => {
    try {
      return JSON.parse(readFileSync(new URL(file, directory), "utf8"));
    } catch {
      throw new GoldenSetError(`${file} is missing or not valid JSON`);
    }
  };
  const set = check(SetSchema, read("golden-set.json"), "golden-set.json");
  return {
    version: set.version,
    repos: set.repos.map(({ repo, github, tests, key }) => ({ repo, github, tests, key: parseGoldenKey(read(key), key) })),
  };
}
