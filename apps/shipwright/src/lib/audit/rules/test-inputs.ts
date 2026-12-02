// Test helper: builds the inputs runRules gets (files + chunks) from a few lines of text. Used by the tests only.
import type { AuditChunkRow, CodeFileRow, RuleInputs } from "./types.ts";

export type Spec = Partial<Omit<CodeFileRow, "path">> & {
  path: string;
  text?: string; // becomes ONE chunk covering the whole text (leave out for a file with no chunk text)
  symbol?: string | null; // the chunk's symbol
};

function languageOf(path: string): string {
  const extension = path.split(".").at(-1) ?? "";
  return ["ts", "tsx", "js", "jsx", "sql"].includes(extension) ? extension : "other";
}

export function inputsOf(...specs: Spec[]): RuleInputs {
  const files: CodeFileRow[] = [];
  const chunksByPath = new Map<string, AuditChunkRow[]>();
  for (const spec of specs) {
    const { text, symbol, ...overrides } = spec;
    files.push({
      language: languageOf(spec.path),
      kind: spec.path.includes("/migrations/") ? "migration" : "lib",
      sizeBytes: text?.length ?? 0,
      sha256: "0".repeat(64),
      symbols: [],
      imports: [],
      envVars: [],
      isClient: false,
      redactions: 0,
      ...overrides,
    });
    if (text !== undefined) {
      chunksByPath.set(spec.path, [{ path: spec.path, symbol: symbol ?? null, startLine: 1, endLine: text.split("\n").length, content: text }]);
    }
  }
  return { files, chunksByPath };
}

// Migrations only: { "20260101_init.sql": "create table ...", ... }. Files are read in name order, like the real thing.
export function migrations(texts: Record<string, string>): RuleInputs {
  return inputsOf(...Object.entries(texts).map(([name, text]) => ({ path: `supabase/migrations/${name}`, text })));
}
