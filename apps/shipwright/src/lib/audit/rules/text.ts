// Small pure helpers the rules share: rebuild a file's lines from its chunks, cut comments out of SQL and JS (keeping every line
// number the same), split SQL into statements, and build a Finding. No I/O.
import { RULES, type RuleId } from "../catalog.ts";
import { fingerprint, type Finding } from "../schema.ts";
import type { AuditChunkRow } from "./types.ts";

export const MAX_QUOTE = 400;
const MAX_TITLE = 90;
const MAX_SUMMARY = 600;
const MAX_FIX_HINT = 400;

// ───────────── lines ─────────────

export type LineMap = Map<number, string>;

// Chunks overlap (windows), so each line number is kept once. A line that is in no chunk is simply missing.
export function rebuildLines(chunks: AuditChunkRow[] | undefined): LineMap {
  const lines: LineMap = new Map();
  if (!chunks) return lines;
  for (const chunk of [...chunks].sort((a, b) => a.startLine - b.startLine)) {
    chunk.content.split("\n").forEach((raw, index) => {
      const n = chunk.startLine + index;
      if (n <= chunk.endLine && !lines.has(n)) lines.set(n, raw.replace(/\r$/, ""));
    });
  }
  return lines;
}

// The file as one text. Missing lines become empty lines, so line numbers in the text match the file.
export function joinLines(lines: LineMap): string {
  let last = 0;
  for (const n of lines.keys()) if (n > last) last = n;
  const out: string[] = [];
  for (let n = 1; n <= last; n += 1) out.push(lines.get(n) ?? "");
  return out.join("\n");
}

// First line (lowest number) whose text matches. `pattern` must not use the g flag.
export function findLine(lines: LineMap, pattern: RegExp): { line: number; text: string } | null {
  for (const n of [...lines.keys()].sort((a, b) => a - b)) {
    const text = lines.get(n) ?? "";
    if (pattern.test(text)) return { line: n, text };
  }
  return null;
}

export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const countNewlines = (text: string) => text.split("\n").length - 1;

// Index of the ")" that closes the "(" at `open`, skipping quoted text. -1 if it never closes.
export function matchParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      const close = text.indexOf(ch, i + 1);
      if (close === -1) return -1;
      i = close;
    } else if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// The quote of a finding: the real lines from..to of the file (from the chunks), trimmed, never longer than 400 characters.
export function quoteOf(lines: LineMap, from: number, to: number): string {
  const picked: string[] = [];
  for (let n = from; n <= to; n += 1) {
    const text = (lines.get(n) ?? "").trim();
    if (text !== "") picked.push(text);
  }
  return clampQuote(picked.join("\n"));
}

export function clampQuote(text: string): string {
  const trimmed = text.trim().slice(0, MAX_QUOTE);
  return trimmed.length >= 3 ? trimmed : `${trimmed}...`.padEnd(3, ".");
}

// ───────────── SQL ─────────────

type SqlToken = { kind: "code" | "comment" | "string" | "quoted" | "dollar"; text: string };

function closeQuote(sql: string, start: number, quote: string): number {
  let j = start + 1;
  while (j < sql.length) {
    if (sql[j] === quote) {
      if (sql[j + 1] === quote) {
        j += 2;
        continue;
      }
      return j + 1;
    }
    j += 1;
  }
  return sql.length;
}

// Cuts SQL into code, comments, 'strings', "identifiers" and $$ bodies $$, so a "--" or a ";" inside a string is never mistaken for code.
function tokenizeSql(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let code = "";
  let i = 0;
  const flush = () => {
    if (code !== "") tokens.push({ kind: "code", text: code });
    code = "";
  };
  while (i < sql.length) {
    const ch = sql[i] as string;
    const next = sql[i + 1];
    let end = -1;
    let kind: SqlToken["kind"] | null = null;
    if (ch === "-" && next === "-") {
      end = sql.indexOf("\n", i);
      if (end === -1) end = sql.length;
      kind = "comment";
    } else if (ch === "/" && next === "*") {
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth > 0) {
        if (sql[j] === "/" && sql[j + 1] === "*") {
          depth += 1;
          j += 2;
        } else if (sql[j] === "*" && sql[j + 1] === "/") {
          depth -= 1;
          j += 2;
        } else j += 1;
      }
      end = j;
      kind = "comment";
    } else if (ch === "'") {
      end = closeQuote(sql, i, "'");
      kind = "string";
    } else if (ch === '"') {
      end = closeQuote(sql, i, '"');
      kind = "quoted";
    } else if (ch === "$" && !/[\w$]/.test(sql[i - 1] ?? "")) {
      const match = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 80));
      if (match) {
        const close = sql.indexOf(match[0], i + match[0].length);
        end = close === -1 ? sql.length : close + match[0].length;
        kind = "dollar";
      }
    }
    if (kind === null) {
      code += ch;
      i += 1;
      continue;
    }
    flush();
    tokens.push({ kind, text: sql.slice(i, end) });
    i = end;
  }
  flush();
  return tokens;
}

const blank = (text: string) => text.replace(/[^\n]/g, " ");

export type SqlStatement = { text: string; startLine: number; endLine: number };

// Splits SQL into statements at ";" (never inside a string or $$ body). Comments are blanked out (the newlines stay), so every
// line number is still right. text is the statement as written (original case), trimmed.
export function sqlStatements(sql: string): SqlStatement[] {
  const out: SqlStatement[] = [];
  let buffer = "";
  let line = 1;
  let startLine = 0;
  let lastLine = 0;
  const push = () => {
    const text = buffer.trim();
    if (text !== "") out.push({ text, startLine, endLine: lastLine });
    buffer = "";
    startLine = 0;
  };
  for (const token of tokenizeSql(sql)) {
    if (token.kind === "comment") {
      buffer += blank(token.text);
      line += countNewlines(token.text);
    } else if (token.kind === "code") {
      for (const ch of token.text) {
        if (ch === ";") {
          push();
          continue;
        }
        buffer += ch;
        if (ch === "\n") line += 1;
        else if (!/\s/.test(ch)) {
          if (startLine === 0) startLine = line;
          lastLine = line;
        }
      }
    } else {
      if (startLine === 0) startLine = line;
      buffer += token.text;
      line += countNewlines(token.text);
      lastLine = line;
    }
  }
  push();
  return out;
}

// The statement with the inside of every 'string' and $$ body $$ replaced by spaces: what is left is the "header", so a word
// that only appears inside a function body (or a string) is never mistaken for part of the header.
export function blankSqlBodies(statement: string): string {
  return tokenizeSql(statement)
    .map((token) => (token.kind === "string" || token.kind === "dollar" || token.kind === "comment" ? blank(token.text) : token.text))
    .join("");
}

// ───────────── JavaScript / TypeScript ─────────────

// Blanks // and /* */ comments (keeps newlines, so line numbers stay). Text inside '…', "…" and `…` is left alone.
export function stripJsComments(code: string): string {
  let out = "";
  let i = 0;
  while (i < code.length) {
    const ch = code[i] as string;
    const next = code[i + 1];
    if (ch === "/" && next === "/") {
      let end = code.indexOf("\n", i);
      if (end === -1) end = code.length;
      out += blank(code.slice(i, end));
      i = end;
    } else if (ch === "/" && next === "*") {
      let end = code.indexOf("*/", i + 2);
      end = end === -1 ? code.length : end + 2;
      out += blank(code.slice(i, end));
      i = end;
    } else if (ch === "'" || ch === '"' || ch === "`") {
      let j = i + 1;
      while (j < code.length && code[j] !== ch) {
        if (code[j] === "\\") j += 1;
        // a ' or " string ends at the end of the line (an unclosed one is a typo or a regex, not code that runs on)
        if (ch !== "`" && code[j] === "\n") break;
        j += 1;
      }
      out += code.slice(i, j + 1);
      i = j + 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  return out;
}

// ───────────── findings ─────────────

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 3)}...`);

// One finding of a plain rule. Severity, area and detector come from the catalog, so a rule can never disagree with it.
export function makeFinding(input: {
  ruleId: RuleId;
  title: string;
  summary: string;
  fixHint: string;
  path: string;
  line: number;
  endLine?: number;
  symbol: string | null;
  quote: string;
  evidenceSummary: string;
}): Finding {
  const rule = RULES[input.ruleId];
  const line = Math.max(1, Math.floor(input.line));
  const endLine = Math.max(line, Math.floor(input.endLine ?? line));
  return {
    rule_id: input.ruleId,
    area: rule.area,
    severity: rule.defaultSeverity,
    title: cut(input.title, MAX_TITLE),
    summary: cut(input.summary, MAX_SUMMARY),
    file_path: input.path,
    line,
    end_line: endLine,
    symbol: input.symbol,
    fingerprint: fingerprint({ ruleId: input.ruleId, path: input.path, symbol: input.symbol }),
    detector: "rule",
    confidence: "high",
    fix_hint: cut(input.fixHint, MAX_FIX_HINT),
    evidence: { summary: input.evidenceSummary, data: { path: input.path, startLine: line, endLine, quote: clampQuote(input.quote) } },
  };
}
