import assert from "node:assert/strict";
import { test } from "node:test";
import { RULES } from "../catalog.ts";
import { findingDraftSchema } from "../schema.ts";
import { runRules } from "./index.ts";
import { inputsOf, migrations } from "./test-inputs.ts";

const messy = () => {
  const inputs = migrations({
    "2_b.sql": "create table public.b (id uuid primary key, a_id uuid references public.a (id));",
    "1_a.sql": "create table public.a (id uuid primary key);\ncreate function public.f() returns int language sql security definer as $$ select 1 $$;",
  });
  const code = inputsOf(
    { path: "src/z.ts", imports: ["ai"], text: "export async function run() {\n  await generateText({ model });\n}", symbol: "run" },
    { path: "src/a.ts", redactions: 1, text: 'const k = "[REDACTED:openai]";' },
  );
  return { files: [...inputs.files, ...code.files], chunksByPath: new Map([...inputs.chunksByPath, ...code.chunksByPath]) };
};

test("runRules: empty input, and files without any chunk text, give no findings and do not throw", () => {
  assert.deepEqual(runRules({ files: [], chunksByPath: new Map() }), []);
  assert.deepEqual(runRules(inputsOf({ path: "supabase/migrations/1_a.sql", kind: "migration" }, { path: "src/a.ts" })), []);
});

test("runRules: broken SQL and odd text do not throw", () => {
  const sql = migrations({ "1_a.sql": "create table (((;;; 'unclosed\n$$ never ends\ncreate policy on on on;\n/* open comment" });
  assert.doesNotThrow(() => runRules(sql));
  assert.doesNotThrow(() => runRules(inputsOf({ path: "src/a.ts", text: "const s = `unclosed\n\"also" })));
});

test("runRules: every finding is a plain rule finding that fits the catalog and the saved shape", () => {
  const findings = runRules(messy());
  assert.ok(findings.length >= 4);
  for (const finding of findings) {
    const rule = RULES[finding.rule_id];
    assert.equal(finding.detector, "rule");
    assert.equal(finding.confidence, "high");
    assert.equal(finding.area, rule.area);
    assert.equal(finding.severity, rule.defaultSeverity);
    assert.ok(finding.title.length >= 8 && finding.title.length <= 90, finding.title);
    assert.ok(finding.summary.length >= 40 && finding.summary.length <= 600, finding.summary);
    assert.ok(finding.fix_hint.length > 0 && finding.fix_hint.length <= 400);
    assert.ok(finding.line >= 1 && finding.end_line >= finding.line);
    assert.equal(finding.evidence.data.path, finding.file_path);
    assert.equal(finding.evidence.data.startLine, finding.line);
    assert.equal(finding.evidence.data.endLine, finding.end_line);
    assert.match(finding.fingerprint, /^[0-9a-f]{64}$/);
    // The same checks the AI's drafts must pass: a rule finding is never sloppier than an agent finding.
    const draft = findingDraftSchema(rule.area).safeParse({
      ruleId: finding.rule_id,
      severity: finding.severity,
      confidence: finding.confidence,
      title: finding.title,
      summary: finding.summary,
      fixHint: finding.fix_hint,
      evidence: finding.evidence.data,
    });
    assert.equal(draft.success, true, JSON.stringify(draft.error?.issues));
  }
});

test("runRules: the same input gives the same findings in the same order (sorted by file, line, rule)", () => {
  const first = runRules(messy());
  const second = runRules(messy());
  assert.deepEqual(first, second);
  const paths = first.map((f) => f.file_path);
  assert.deepEqual(paths, [...paths].sort());
});

test("runRules: two findings with the same rule, file and symbol become one (the database refuses duplicates in one save)", () => {
  const inputs = inputsOf({ path: "src/lib/a.ts", text: "x", imports: ["ai"] });
  inputs.chunksByPath.set("src/lib/a.ts", [
    { path: "src/lib/a.ts", symbol: null, startLine: 1, endLine: 1, content: "generateText({ model });" },
    { path: "src/lib/a.ts", symbol: null, startLine: 3, endLine: 3, content: "streamText({ model, abortSignal: req.signal });" },
  ]);
  const findings = runRules(inputs);
  assert.equal(findings.length, 1);
  assert.equal(new Set(findings.map((f) => f.fingerprint)).size, findings.length);
});

test("runRules: moving code does not change a fingerprint (the line is not part of it)", () => {
  const at = (pad: string) => runRules(inputsOf({ path: "src/lib/a.ts", imports: ["ai"], text: `${pad}export async function run() {\n  await generateText({ model });\n}`, symbol: "run" }))[0];
  assert.equal(at("")?.fingerprint, at("\n\n\n")?.fingerprint);
  assert.notEqual(at("")?.line, at("\n\n\n")?.line);
});
