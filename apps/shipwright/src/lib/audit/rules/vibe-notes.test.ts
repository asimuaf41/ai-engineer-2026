// repo-rules: allow-secret-samples
// The Vibe Notes demo app has a planted bug: a service key with a browser prefix. Its variable name has to appear in this file.
//
// The end-to-end check: the 10 files of the Vibe Notes demo are read like the index reads a repo (the real mapFile + chunkFile,
// only the kinds the audit loads), runRules runs on them, and the result is compared with the answer key in
// evals/audit/vibe-notes.expected.json (the rows whose detector is "rule"). The demo repo is stored with a ".txt" added to every
// file (so no tool compiles or lints it), and env.txt stands for ".env".
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { chunkFile } from "../../code-index/chunk.ts";
import { mapFile } from "../../code-index/code-map.ts";
import type { RepoFile } from "../../code-index/unpack-repo.ts";
import { AUDIT_CHUNK_KINDS } from "../kinds.ts";
import { runRules } from "./index.ts";
import type { AuditChunkRow, CodeFileRow } from "./types.ts";

const FIXTURES = fileURLToPath(new URL("./__fixtures__/vibe-notes/", import.meta.url));
const KEY_FILE = fileURLToPath(new URL("../../../../evals/audit/vibe-notes.expected.json", import.meta.url));
const HAS_ENV = existsSync(`${FIXTURES}env.txt`);

function walk(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(`${dir}${entry.name}/`, `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]));
}

const realPath = (stored: string) => (stored === "env.txt" ? ".env" : stored.replace(/\.txt$/, ""));

function loadInputs() {
  const kinds: readonly string[] = AUDIT_CHUNK_KINDS;
  const files: CodeFileRow[] = [];
  const chunksByPath = new Map<string, AuditChunkRow[]>();
  for (const stored of walk(FIXTURES).sort()) {
    const text = readFileSync(`${FIXTURES}${stored}`, "utf8");
    const repoFile: RepoFile = { path: realPath(stored), text, sizeBytes: Buffer.byteLength(text) };
    const info = mapFile(repoFile);
    files.push({
      path: info.path,
      language: info.language,
      kind: info.kind,
      sizeBytes: info.sizeBytes,
      sha256: info.sha256,
      symbols: [],
      imports: info.imports,
      envVars: info.envVars,
      isClient: info.isClient,
      redactions: info.redactions,
    });
    if (kinds.includes(info.kind)) {
      chunksByPath.set(info.path, chunkFile(repoFile, info).map((c) => ({ path: c.path, symbol: c.symbol, startLine: c.startLine, endLine: c.endLine, content: c.content })));
    }
  }
  return { files, chunksByPath };
}

const keySchema = z.object({
  expected: z.array(z.object({ id: z.number(), ruleId: z.string(), path: z.string(), detector: z.string(), severity: z.string() })),
  mustNotFlag: z.array(z.object({ path: z.string() })),
});
const key = keySchema.parse(JSON.parse(readFileSync(KEY_FILE, "utf8")));
const ruleRows = key.expected.filter((row) => row.detector === "rule" && (HAS_ENV || row.path !== ".env"));

const findings = runRules(loadInputs());
const pair = (ruleId: string, path: string) => `${ruleId} | ${path}`;

test("vibe-notes: the fixtures are all there (9 files, plus env.txt when copied)", () => {
  assert.equal(walk(FIXTURES).length, HAS_ENV ? 10 : 9);
});

test("vibe-notes: every rule row of the answer key is found, with the key's severity", () => {
  for (const row of ruleRows) {
    const hit = findings.find((f) => f.rule_id === row.ruleId && f.file_path === row.path);
    assert.ok(hit, `missing: ${pair(row.ruleId, row.path)}`);
    assert.equal(hit.severity, row.severity, pair(row.ruleId, row.path));
  }
});

test("vibe-notes: nothing else is reported (no false alarms), and the decoys stay clean", () => {
  const allowed = new Set(ruleRows.map((row) => pair(row.ruleId, row.path)));
  for (const finding of findings) assert.ok(allowed.has(pair(finding.rule_id, finding.file_path)), `unexpected: ${pair(finding.rule_id, finding.file_path)} (${finding.symbol})`);
  for (const decoy of key.mustNotFlag) assert.equal(findings.filter((f) => f.file_path === decoy.path).length, 0, decoy.path);
  assert.equal(findings.filter((f) => f.file_path === "src/app/api/stripe/webhook/route.ts").length, 0);
});

test("vibe-notes: the symbols are the ones a founder would name", () => {
  const symbolsOf = (ruleId: string) => findings.filter((f) => f.rule_id === ruleId).map((f) => f.symbol).sort();
  assert.deepEqual(symbolsOf("secrets.public_prefix"), ["NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY"]);
  assert.deepEqual(symbolsOf("secrets.service_key_client"), ["NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY"]);
  assert.deepEqual(symbolsOf("rls.disabled"), ["profiles"]);
  assert.deepEqual(symbolsOf("rls.policy_always_true"), ["notes"]);
  assert.deepEqual(symbolsOf("rls.user_metadata_in_policy"), ["team_settings"]);
  assert.deepEqual(symbolsOf("rls.definer_no_search_path"), ["make_me_admin"]);
  assert.deepEqual(symbolsOf("perf.missing_fk_index"), ["notes.author_id", "team_settings.owner_id"]);
  assert.deepEqual(symbolsOf("ai.no_max_tokens"), ["POST"]);
  if (HAS_ENV) assert.deepEqual(symbolsOf("secrets.committed"), [null]);
});

test("vibe-notes: the committed .env finding shows only a masked line", { skip: !HAS_ENV }, () => {
  const finding = findings.find((f) => f.rule_id === "secrets.committed");
  assert.match(finding?.evidence.data.quote as string, /\[REDACTED:/);
});

test("vibe-notes: the quotes are real lines of the fixtures (the import-line fallback is the one exception)", () => {
  const inputs = loadInputs();
  for (const finding of findings) {
    if (finding.rule_id === "secrets.committed") continue;
    const quote = finding.evidence.data.quote as string;
    // The index does not save the import lines of a file as chunk text, so for "a client file imports a key" the quote is rebuilt
    // from the import itself (`from "<what is imported>"`) and the line is 1. That is the agreed fallback.
    if (finding.rule_id === "secrets.service_key_client" && /^from "/.test(quote)) {
      assert.equal(finding.line, 1);
      continue;
    }
    const text = (inputs.chunksByPath.get(finding.file_path) ?? []).map((c) => c.content).join("\n");
    assert.ok(text.includes((quote.split("\n")[0] ?? "").slice(0, 40)), `${finding.rule_id} ${finding.file_path}: quote not found in the code`);
  }
});

test("vibe-notes: the table (what runRules found next to the rule rows of the answer key)", () => {
  const left = findings.map((f) => `${f.rule_id.padEnd(30)} | ${f.file_path.padEnd(46)} | ${f.symbol ?? "-"}`);
  const right = ruleRows.map((row) => `#${String(row.id).padEnd(2)} ${row.ruleId.padEnd(30)} | ${row.path}`);
  const rows = Math.max(left.length, right.length);
  const width = Math.max(...left.map((l) => l.length), 10);
  const lines = [`${"runRules (rule id | path | symbol)".padEnd(width)}   answer key (rule rows)`];
  for (let i = 0; i < rows; i += 1) lines.push(`${(left[i] ?? "").padEnd(width)}   ${right[i] ?? ""}`);
  console.log(`\n${lines.join("\n")}\n`);
  assert.equal(findings.length >= ruleRows.length, true);
});
