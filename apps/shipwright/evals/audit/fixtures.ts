// A golden repo's fixture folder (evals/audit/golden/fixtures/<repo>/), read the way the code index reads a real repo, so the
// free rules can run on it with no database. Every file is stored with ".txt" added (no tool compiles or lints it), and
// env.txt stands for ".env".
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AUDIT_CHUNK_KINDS } from "../../src/lib/audit/kinds.ts";
import { runRules } from "../../src/lib/audit/rules/index.ts";
import type { AuditChunkRow, CodeFileRow } from "../../src/lib/audit/rules/types.ts";
import { chunkFile } from "../../src/lib/code-index/chunk.ts";
import { mapFile } from "../../src/lib/code-index/code-map.ts";
import type { RepoFile } from "../../src/lib/code-index/unpack-repo.ts";
import type { ScoredFinding } from "./score.ts";

export const fixtureFolder = (repo: string): string => fileURLToPath(new URL(`./golden/fixtures/${repo}/`, import.meta.url));

// The stored file names, "/"-separated and sorted.
export function fixtureFiles(repo: string): string[] {
  const walk = (dir: string, prefix: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(`${dir}${entry.name}/`, `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]));
  return walk(fixtureFolder(repo), "").sort();
}

const realPath = (stored: string) => (stored === "env.txt" ? ".env" : stored.replace(/\.txt$/, ""));

export function fixtureInputs(repo: string): { files: CodeFileRow[]; chunksByPath: Map<string, AuditChunkRow[]> } {
  const kinds: readonly string[] = AUDIT_CHUNK_KINDS;
  const files: CodeFileRow[] = [];
  const chunksByPath = new Map<string, AuditChunkRow[]>();
  for (const stored of fixtureFiles(repo)) {
    const text = readFileSync(`${fixtureFolder(repo)}${stored}`, "utf8");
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

export const fixtureRuleFindings = (repo: string): ScoredFinding[] =>
  runRules(fixtureInputs(repo)).map((finding) => ({ ruleId: finding.rule_id, path: finding.file_path, detector: "rule", severity: finding.severity }));
