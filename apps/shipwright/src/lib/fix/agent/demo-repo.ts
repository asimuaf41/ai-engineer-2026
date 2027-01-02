// The Vibe Notes demo repo (the golden set fixtures) as a FixRepo, for the tests and scripts/try-fix.ts. Not used by the app.
// It is indexed exactly like a real repo (same file map, same chunks). Only the search is simpler: it counts matching words.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AuditChunkRow, CodeFileRow } from "../../audit/rules/types.ts";
import { chunkFile } from "../../code-index/chunk.ts";
import { mapFile } from "../../code-index/code-map.ts";
import type { FixRepo, FixSearchHit } from "./tools.ts";

const ROOT = fileURLToPath(new URL("../../../../evals/audit/golden/fixtures/vibe-notes", import.meta.url));

function textsUnder(folder: string, prefix = ""): [string, string][] {
  return readdirSync(folder)
    .sort()
    .flatMap((name): [string, string][] => {
      const full = join(folder, name);
      if (statSync(full).isDirectory()) return textsUnder(full, `${prefix}${name}/`);
      // Only the ".txt" fixtures: ".txt" is there so tools don't treat them as real code.
      return name.endsWith(".txt") ? [[`${prefix}${name.slice(0, -4)}`, readFileSync(full, "utf8")]] : [];
    });
}

export function repoOfTexts(texts: Record<string, string>): FixRepo & { texts: Record<string, string> } {
  const files: CodeFileRow[] = [];
  const chunksByPath = new Map<string, AuditChunkRow[]>();
  for (const [path, text] of Object.entries(texts)) {
    const file = { path, text, sizeBytes: Buffer.byteLength(text, "utf8") };
    const info = mapFile(file);
    files.push(info);
    chunksByPath.set(path, chunkFile(file, info));
  }

  const searchCode = async (query: string): Promise<FixSearchHit[]> => {
    const words = query.toLowerCase().split(/[^a-z0-9_]+/).filter((word) => word.length > 2);
    return [...chunksByPath.values()]
      .flat()
      .map((chunk) => ({ chunk, score: words.filter((word) => `${chunk.path}\n${chunk.content}`.toLowerCase().includes(word)).length }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map(({ chunk }) => ({ path: chunk.path, symbol: chunk.symbol, startLine: chunk.startLine, endLine: chunk.endLine, snippet: chunk.content.split("\n").slice(0, 12).join("\n") }));
  };

  return {
    texts,
    paths: new Set(Object.keys(texts)),
    envVars: files.flatMap((file) => file.envVars),
    rules: { files, chunksByPath },
    readFile: async (path) => texts[path] ?? null,
    searchCode,
  };
}

export const demoRepo = () => repoOfTexts(Object.fromEntries(textsUnder(ROOT)));
