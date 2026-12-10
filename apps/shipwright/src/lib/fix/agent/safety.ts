// Extra rules for patches and words that an AI wrote from untrusted code. Pure. They come ON TOP of guard.ts.
// Think of the repo as hostile: it may hold text that talks the model into a harmful patch or a harmful sentence.
import { builtinModules } from "node:module";
import { blankSqlBodies, sqlStatements } from "../../audit/rules/text.ts";
import { redactSecrets } from "../../code-index/redact.ts";
import { moduleNames } from "../ast.ts";
import type { FixEdit } from "../types.ts";

// ───────────── secrets ─────────────

// More key shapes than the index masks (redact.ts must stay in step with the secret hook, so these live here).
const MORE_SECRETS: readonly { kind: string; pattern: RegExp }[] = [
  { kind: "private-key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { kind: "jwt", pattern: /eyJ[\w-]{5,}\.eyJ[\w-]{5,}\.[\w-]{5,}/g },
  { kind: "aws-key", pattern: /AKIA[0-9A-Z]{16}/g },
  { kind: "ai-provider-key", pattern: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g },
  { kind: "stripe-key", pattern: /\b(?:sk_test|sk_live|rk_live|rk_test|whsec)_[A-Za-z0-9+/=]{12,}/g },
  { kind: "supabase-key", pattern: /sb_secret_[A-Za-z0-9_-]{10,}/g },
  { kind: "github-token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g },
  { kind: "slack-token", pattern: /xox[abprs]-[A-Za-z0-9-]{10,}/g },
  { kind: "google-key", pattern: /\bAIza[\w-]{30,}/g },
  { kind: "sendgrid-key", pattern: /\bSG\.[\w-]{16,}\.[\w-]{16,}/g },
  { kind: "resend-key", pattern: /\bre_(?=[A-Za-z0-9_]*\d)(?=[A-Za-z0-9_]*[A-Z])[A-Za-z0-9_]{24,}/g },
  { kind: "gitlab-token", pattern: /\bglpat-[\w-]{20,}/g },
  // A password may contain "$", but "${...}" is a placeholder, not a password.
  { kind: "url-password", pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?|https?):\/\/[^\s:"'`/@]*:(?:(?!\$\{)[^\s"'`/@<{[])+@/g },
];

// Line numbers stay the same, so the model can still point at a line.
export function maskSecrets(text: string): string {
  let out = redactSecrets(text).text;
  for (const { kind, pattern } of MORE_SECRETS) out = out.replace(pattern, (found) => `[REDACTED:${kind}]${"\n".repeat(found.split("\n").length - 1)}`);
  return out;
}

export const hasSecret = (text: string): boolean => maskSecrets(text) !== text;

// A diff shows a few lines around a change, and they can start in the MIDDLE of a long key, where no pattern matches any more. So the
// whole files are checked, and no line of the diff may be one of their secret lines.
export function diffShowsSecret(diff: string, files: ReadonlyMap<string, string>): boolean {
  const secretLines = new Set<string>();
  for (const text of files.values()) {
    const masked = maskSecrets(text).split("\n");
    text.split("\n").forEach((line, index) => {
      if (line !== masked[index] && line.trim() !== "") secretLines.add(line.trim());
    });
  }
  return hasSecret(diff) || diff.split("\n").some((line) => secretLines.has(line.slice(1).trim()));
}

// ───────────── links in sentences a person reads ─────────────

const SCHEME = /\b[a-z][a-z0-9+.-]*:(?:\/\/|\\\\)[^\s"'`<>)]*/gi;
const LOCAL = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#][^\s@]*)?$/i;
// "evil.example/login", "//evil.example", "help@evil.com". File names (route.ts) and code (event.data.object) don't end in these.
const DOMAIN = /(?:\/\/|\b)(?:[a-z0-9-]+\.)+(?:com|net|org|io|app|dev|co|ai|xyz|biz|ru|cn|tk|ly|gg|sh|zip|me|site|online|click|example|invalid|test)(?![a-z0-9_-]|\.[a-z0-9])/i;
const IP_ADDRESS = /\b(?!127\.0\.0\.1\b)(?:\d{1,3}\.){3}\d{1,3}\b/;
const EMAIL = /[^\s@]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/i;

// true when the sentence would send the reader somewhere. Test steps may name localhost.
export function hasLink(text: string): boolean {
  const plain = text.normalize("NFKC");
  const rest = plain.replace(SCHEME, (url) => (LOCAL.test(url.replace(/[.,;:!]+$/, "")) ? " " : " bad.invalid "));
  return DOMAIN.test(rest) || IP_ADDRESS.test(rest) || EMAIL.test(rest) || /\bwww\./i.test(rest);
}

// ───────────── SQL the AI wrote ─────────────

// Never allowed, at the top of a migration or inside a function.
const SQL_REFUSED: readonly RegExp[] = [
  /\bdrop\s+(?:table|foreign\s+table|schema|database|column|type|view|materialized\s+view|sequence|extension|role|owned)\b/i,
  /\balter\s+table\b[^;]*\bdrop\b(?!\s+(?:policy|constraint|default|not\s+null)\b)/i,
  /\btruncate\b/i,
  /\b(?:disable|no\s+force)\s+row\s+level\s+security\b/i,
  /\bbypassrls\b/i,
  /\b(?:create|alter)\s+(?:role|user)\b/i,
  /\bcopy\b[^;]*\b(?:to|from)\s+program\b/i,
  /\bgrant\b[^;]*\bto\b[^;]*\b(?:anon|public)\b/i,
  // SQL built from text can hide any of the above.
  /\bexecute\b(?!\s+(?:on|function|procedure)\b)/i,
];

// Changing rows. Not allowed in the migration itself; a function (a sign-up trigger, say) may do it when it is called later.
const WRITES_DATA = /\bdelete\s+from\b|\binsert\s+into\b|\bmerge\s+into\b|\bupdate\s+(?:only\s+)?[\w."]+(?:\s+(?:as\s+)?(?!set\b)\w+)?\s+set\b/i;
const IS_FUNCTION = /^create\s+(?:or\s+replace\s+)?(?:function|procedure)\b/i;

const triggerName = (statement: string, verb: RegExp) => verb.exec(statement)?.[1]?.toLowerCase();

function judgeSql(sql: string): { refused: boolean; writingFunction: boolean } {
  // The repo's SQL reader knows strings and $$ bodies, so text inside them can't pose as a comment or end a statement.
  const statements = sqlStatements(sql).map((statement) => ({ whole: statement.text, header: blankSqlBodies(statement.text).trim() }));
  const recreated = new Set(statements.map((item) => triggerName(item.header, /^create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+([\w"]+)/i)));
  let refused = false;
  let writingFunction = false;
  for (const { whole, header } of statements) {
    const isFunction = IS_FUNCTION.test(header);
    const text = isFunction ? whole : header;
    if (SQL_REFUSED.some((pattern) => pattern.test(text))) refused = true;
    if (/^(?:do|call)\b/i.test(header)) refused = true;
    // "drop trigger x" is fine only as the first half of making x again.
    const dropped = triggerName(header, /^drop\s+trigger\s+(?:if\s+exists\s+)?([\w"]+)/i);
    if (dropped !== undefined && !recreated.has(dropped)) refused = true;
    if (WRITES_DATA.test(text)) {
      if (isFunction) writingFunction = true;
      else refused = true;
    }
  }
  // A function that writes, called by the same migration, would change data now.
  if (writingFunction && statements.some((item) => /^(?:select|with)\b/i.test(item.header))) refused = true;
  return { refused, writingFunction };
}

const SQL_FLAGGED: readonly { pattern: RegExp; say: string }[] = [
  { pattern: /\bsecurity\s+definer\b/i, say: "creates a function that runs with its owner's rights" },
  { pattern: /\b(?:using|with\s+check)\s*\(\s*true\s*\)/i, say: "adds a rule that lets everyone through" },
  { pattern: /\bgrant\b/i, say: "gives a database role new rights" },
  { pattern: /\brevoke\b/i, say: "takes rights away from a database role" },
  { pattern: /\bdrop\s+(?:policy|function|procedure|routine|aggregate|domain|index|constraint|trigger)\b/i, say: "removes something from your database" },
];

export function sqlRules(edits: readonly FixEdit[]): { refusals: string[]; flags: string[] } {
  const refusals: string[] = [];
  const flags = new Set<string>();
  for (const edit of edits) {
    if (!edit.path.toLowerCase().endsWith(".sql")) continue;
    const judged = judgeSql(edit.replace);
    const sql = sqlStatements(edit.replace).map((statement) => statement.text).join(";\n");
    if (judged.writingFunction) flags.add("The SQL creates a function that changes rows when it runs.");
    if (judged.refused) {
      refusals.push("The SQL deletes or changes data, opens access to strangers, turns protection off, or builds commands from text. A fix may not do that.");
    }
    flags.add("This fix changes your database. Read the SQL before you approve it.");
    for (const { pattern, say } of SQL_FLAGGED) if (pattern.test(sql)) flags.add(`The SQL ${say}.`);
  }
  return { refusals, flags: [...flags] };
}

// ───────────── code the AI wrote ─────────────

const RUNS_EARLY = /(?:^|\/)(?:[\w.-]+\.config\.[cm]?[jt]s|middleware\.[jt]s|proxy\.[jt]s|instrumentation(?:-client)?\.[jt]s)$/i;
const NETWORK = /\bfetch\s*\(|\baxios\b|\bXMLHttpRequest\b|\bsendBeacon\b|\bnew\s+(?:WebSocket|EventSource)\b/g;

export function codeFlags(edits: readonly FixEdit[]): string[] {
  const flags = new Set<string>();
  for (const edit of edits) {
    if (RUNS_EARLY.test(edit.path)) flags.add(`${edit.path}: this file runs when your app is built or on every request.`);
    if ((edit.replace.match(NETWORK)?.length ?? 0) > (edit.find?.match(NETWORK)?.length ?? 0)) flags.add(`${edit.path}: the fix adds a call over the network. Check where it goes.`);
  }
  return [...flags];
}

const LOCAL_IMPORT = /^(?:\.|\/|@\/|~\/|#|node:)/;
const packageOf = (specifier: string) => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

// Libraries a patch STARTS to import that the project neither lists in a package.json nor already imports somewhere.
// `before` and `after` are whole files; `aliases` are the path shortcuts of tsconfig.json ("@lib/").
export function unlistedImports(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>, known: ReadonlySet<string>, aliases: readonly string[] = []): string[] {
  const names: string[] = [];
  for (const [path, text] of after) {
    if (!/\.[cm]?[jt]sx?$/i.test(path)) continue;
    const had = new Set(moduleNames(path, before.get(path) ?? ""));
    for (const specifier of moduleNames(path, text)) {
      if (had.has(specifier) || LOCAL_IMPORT.test(specifier) || aliases.some((alias) => specifier.startsWith(alias))) continue;
      const name = packageOf(specifier);
      if (!known.has(name) && !builtinModules.includes(name)) names.push(name);
    }
  }
  return [...new Set(names)];
}

// The "@something/*" keys of tsconfig "paths". Read as text, because tsconfig files may hold comments.
export const aliasesOf = (tsconfig: string): string[] => [...tsconfig.matchAll(/"([^"*\s]+\/)\*"\s*:/g)].map((match) => match[1] as string);

// The names in the dependency lists of one package.json. Odd JSON gives none.
export function dependenciesOf(packageJson: string): string[] {
  try {
    const parsed: unknown = JSON.parse(packageJson);
    if (typeof parsed !== "object" || parsed === null) return [];
    return ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((key) => {
      const list = (parsed as Record<string, unknown>)[key];
      return typeof list === "object" && list !== null ? Object.keys(list) : [];
    });
  } catch {
    return [];
  }
}

export const knownPackagesOf = (specifiers: readonly string[]) => specifiers.filter((specifier) => !LOCAL_IMPORT.test(specifier)).map(packageOf);

// Env files in any spelling: ".env", ".env.local", "prod.env", ".envrc", ".ENV". Not "env.ts", which is ordinary code.
export const looksLikeEnvFile = (path: string): boolean => /^\.env|\.env$/i.test(path.split("/").at(-1) ?? "");
