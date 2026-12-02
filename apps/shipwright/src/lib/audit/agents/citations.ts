// Checks that a finding really points at the code it claims. Pure (the caller passes in how to read lines).
//
// The model quotes lines; we check the quote against the repository. A finding that cannot show its code is never saved, and the
// error text tells the model exactly what was wrong so it can fix the citation (it gets two tries per rule + file).
import type { AuditChunkRow, CodeFileRow } from "../rules/types.ts";

export const MAX_CITATION_LINES = 80;
export const CITATION_MARGIN = 3; // the quote may sit a few lines outside the numbers the model gave

export type CitationDraft = { ruleId: string; evidence: { path: string; startLine: number; endLine: number; quote: string } };
export type ReadLinesFn = (input: { path: string; from: number; to: number }) => Promise<{ lines: { n: number; text: string }[]; total: number | null }>;
// On success: where the quote REALLY is (it may sit up to 3 lines away from the numbers the model gave) and the symbol there.
export type CitationResult = { ok: true; symbol: string | null; startLine: number; endLine: number } | { ok: false; symbol: null; error: string };

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

// The symbol of the chunk that contains `line` (the smallest one, when windows overlap).
export function symbolAt(chunks: AuditChunkRow[] | undefined, line: number): string | null {
  let best: AuditChunkRow | null = null;
  for (const chunk of chunks ?? []) {
    if (line < chunk.startLine || line > chunk.endLine) continue;
    if (!best || chunk.endLine - chunk.startLine < best.endLine - best.startLine) best = chunk;
  }
  return best?.symbol ?? null;
}

// The line where the quote starts, and the line where it ends (as many lines as the quote has). Null when the first line of the quote
// is not on a single line of the file (a quote that starts in the middle of a wrapped line): then the model's numbers are kept.
function locateQuote(lines: { n: number; text: string }[], quote: string, near: number): { startLine: number; endLine: number } | null {
  const quoteLines = quote.split("\n").map(collapse).filter((line) => line !== "");
  const first = quoteLines[0];
  if (first === undefined) return null;
  // When the first line shows up more than once in the window, the one closest to the numbers the model gave wins.
  const hit = lines.filter((line) => collapse(line.text).includes(first)).sort((a, b) => Math.abs(a.n - near) - Math.abs(b.n - near))[0];
  return hit ? { startLine: hit.n, endLine: hit.n + quoteLines.length - 1 } : null;
}

export async function verifyCitation(
  draft: CitationDraft,
  context: { files: CodeFileRow[]; chunksByPath: Map<string, AuditChunkRow[]> },
  readLines: ReadLinesFn,
): Promise<CitationResult> {
  const { path, startLine, endLine, quote } = draft.evidence;
  const fail = (error: string): CitationResult => ({ ok: false, symbol: null, error });

  if (!context.files.some((file) => file.path === path)) {
    return fail(`The file "${path}" is not in the code map. Use a path exactly as list_files or search_code shows it.`);
  }
  if (endLine < startLine) return fail(`endLine (${endLine}) is before startLine (${startLine}) in ${path}. Give the first line as startLine and the last as endLine.`);
  if (endLine > startLine + MAX_CITATION_LINES) {
    return fail(`A citation can cover at most ${MAX_CITATION_LINES} lines, but lines ${startLine}-${endLine} of ${path} cover ${endLine - startLine + 1}. Quote only the lines that show the problem.`);
  }

  const { lines } = await readLines({ path, from: Math.max(1, startLine - CITATION_MARGIN), to: endLine + CITATION_MARGIN });
  if (lines.length === 0) return fail(`No code is stored for lines ${startLine}-${endLine} of ${path}. Check the line numbers with read_file.`);

  const haystack = collapse(lines.map((line) => line.text).join("\n"));
  const needle = collapse(quote);
  if (needle === "" || !haystack.includes(needle)) {
    const prefixed = /^\s*\d+\|/m.test(quote);
    return fail(
      `quote not found in lines ${startLine}-${endLine} of ${path}; copy it from read_file output without the line numbers${prefixed ? " (your quote still starts with a line-number prefix like \"12| \")" : ""}.`,
    );
  }
  const located = locateQuote(lines, quote, startLine) ?? { startLine, endLine };
  return { ok: true, symbol: symbolAt(context.chunksByPath.get(path), located.startLine), ...located };
}

// Counts failed citations per rule + file. The second failure drops the draft for good (so a model that cannot find its quote moves on).
export function createCitationTracker(maxAttempts = 2) {
  const failures = new Map<string, number>();
  const keyOf = (ruleId: string, path: string) => `${ruleId}|${path}`;
  return {
    isDropped: (ruleId: string, path: string) => (failures.get(keyOf(ruleId, path)) ?? 0) >= maxAttempts,
    // Records one failed attempt. Returns true when THIS attempt is the one that drops the draft.
    fail(ruleId: string, path: string): boolean {
      const key = keyOf(ruleId, path);
      const count = (failures.get(key) ?? 0) + 1;
      failures.set(key, count);
      return count === maxAttempts;
    },
  };
}
