// The guard: the list of things a fix may never do (Day 18). Pure. It runs on EVERY edit, from a template or from the AI.
//
// A refusal stops the fix. A flag does not: it is shown to the founder ("look carefully at ..."). Setup steps are things the founder
// must do before merging. The guard only reads the text of the edits and says what is wrong in plain words; it never echoes code.
import type { FixEdit } from "./types.ts";

export const MAX_FILES = 4;
export const MAX_CHANGED_LINES = 150;
const ALLOWED_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".sql", ".md"] as const;
const NEW_MIGRATION = /^supabase\/migrations\/(\d{14})_shipwright_[a-z0-9_]+\.sql$/;
const LOCK_FILE = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|bun\.lockb?|deno\.lock|composer\.lock|Gemfile\.lock|poetry\.lock|Cargo\.lock)$|\.lock$/i;

export type GuardContext = {
  files: ReadonlyMap<string, string>; // the files the edits read, as they are now (for "is this host already used?")
  migrationPaths: readonly string[]; // every migration that exists at the commit
  knownEnvVars: ReadonlySet<string>; // env var names the code map already knows
  changedLines: number; // lines added + lines removed by all edits together
};

export type GuardResult = { refusals: string[]; flags: string[]; setupSteps: string[] };

const label = (path: string) => `"${path.length > 100 ? `${path.slice(0, 97)}...` : path}"`;

// Is this path one a fix may touch at all? Used before a file is even read.
export function refusePath(path: string): string | null {
  const name = label(path);
  if (path === "" || path.startsWith("/") || /^[A-Za-z]:/.test(path)) return `${name} is an absolute path. Fixes may only change files inside your repo.`;
  // One spelling per file: no backslashes, no empty or "." parts, no hidden characters. Otherwise "./supabase//migrations/x.sql" would
  // be the same file as "supabase/migrations/x.sql" for GitHub and a different one for the checks below.
  if (path.includes("\\") || /[\u0000-\u001f]/.test(path)) return `${name} is not a plain file path.`;
  const parts = path.split("/");
  if (parts.some((part) => part === "" || part === ".")) return `${name} is not a plain file path.`;
  if (parts.includes("..")) return `${name} leaves your repo folder.`;
  // Case does not matter: on many computers a differently cased name is the same file.
  const lower = parts.map((part) => part.toLowerCase());
  if (lower.some((part) => part.startsWith(".env"))) return `${name} is an environment file. Fixes never touch files that hold secrets.`;
  if (lower[0] === ".github") return `${name} is in .github. Fixes never change your build and deploy settings.`;
  if (lower.includes(".git")) return `${name} is inside .git. Fixes never touch git itself.`;
  if (lower.includes("node_modules")) return `${name} is inside node_modules.`;
  if (lower.at(-1) === "package.json") return `${name} is a package.json. Fixes never change your dependencies.`;
  if (LOCK_FILE.test(path)) return `${name} is a lock file. Fixes never change your dependencies.`;
  if (!ALLOWED_EXTENSIONS.some((extension) => path.toLowerCase().endsWith(extension))) return `${name} is not a text file we are allowed to change.`;
  return null;
}

const newestTimestamp = (paths: readonly string[]) =>
  paths.reduce((newest, path) => {
    const stamp = /(\d{14})_/.exec(path.split("/").at(-1) ?? "")?.[1] ?? "";
    return stamp > newest ? stamp : newest;
  }, "");

function refuseMigration(edit: FixEdit, ctx: GuardContext): string | null {
  const inMigrations = edit.path.toLowerCase().startsWith("supabase/migrations/");
  const name = label(edit.path);
  if (inMigrations && (edit.kind === "replace" || ctx.migrationPaths.includes(edit.path))) {
    return `${name} is an old migration that may already have run on your database. A fix must add a NEW migration instead.`;
  }
  if (inMigrations || edit.kind === "create") {
    const match = NEW_MIGRATION.exec(edit.path);
    if (inMigrations && !match) return `${name} is not named like a Shipwright migration (supabase/migrations/<14 digits>_shipwright_<name>.sql).`;
    if (match && (match[1] as string) <= newestTimestamp(ctx.migrationPaths)) {
      return `${name} has a timestamp that is not newer than your newest migration, so your database tool would refuse to run it.`;
    }
  }
  return null;
}

// Any scheme (https, http, ws, wss, ftp ...) followed by // or \\, and a protocol-relative "//host.tld" right after a quote or bracket.
// A plain comment ("// see the docs") is not a link.
const URL_HOST = /(?:\b[a-z][a-z0-9+.-]*:(?:\/\/|\\\\)|(?<=["'`(=])\/\/(?=[^\s/"'`)<>\\?#]*\.))([^\s/"'`)<>\\?#]+)/gi;
const hostsOf = (text: string) => new Set([...text.matchAll(URL_HOST)].map((match) => (match[1] as string).toLowerCase()));

const SECRET_LOOKING: readonly { pattern: RegExp; what: string }[] = [
  { pattern: /sb_secret_/, what: "a Supabase secret key" },
  { pattern: /sk_live_/, what: "a live Stripe key" },
  { pattern: /eyJ[\w-]{5,}\.eyJ[\w-]{5,}\.[\w-]{5,}/, what: "a signed token (JWT)" },
  { pattern: /AKIA[0-9A-Z]{16}/, what: "an AWS access key" },
  { pattern: /sk-ant-|sk-proj-/, what: "an AI provider key" },
  { pattern: /ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/, what: "a GitHub token" },
  { pattern: /xox[bp]-[A-Za-z0-9-]{10,}/, what: "a Slack token" },
];

function refuseText(edit: FixEdit, original: string | undefined): string[] {
  const text = edit.replace;
  const name = label(edit.path);
  const out: string[] = [];
  const known = hostsOf(original ?? "");
  for (const host of hostsOf(text)) {
    if (!known.has(host)) out.push(`The change to ${name} adds a link to a new website (${host.slice(0, 60)}). Fixes may only use websites the file already uses.`);
  }
  if (/\beval\s*\(|\bnew\s+Function\s*\(|child_process/.test(text)) out.push(`The change to ${name} runs code from text or starts other programs.`);
  // Invisible and direction-changing characters can make the diff a person reads differ from what would run.
  if (/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/.test(text)) out.push(`The change to ${name} contains hidden characters, so what you read may not be what runs.`);
  for (const { pattern, what } of SECRET_LOOKING) if (pattern.test(text)) out.push(`The change to ${name} contains something that looks like ${what}. Keys never go into a fix.`);
  if (/[A-Za-z0-9+/]{201,}={0,2}/.test(text)) out.push(`The change to ${name} contains a very long encoded block, which may hide something.`);
  return out;
}

// Also inside camelCase and snake_case names (verifySignature, is_authenticated), but not "author".
const SENSITIVE_WORD = /(auth(?!or)|verif|signature|polic(?:y|ies))/i;
const SAYS: Record<string, string> = { verif: "verify", policies: "policy" };
const ENV_NAME = /(?:process\.env\.|import\.meta\.env\.)([A-Z][A-Z0-9_]*)|(?:process\.env|import\.meta\.env)\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]|Deno\.env\.get\(\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g;

function flagsFor(edit: FixEdit, ctx: GuardContext): { flags: string[]; setupSteps: string[] } {
  const flags: string[] = [];
  const setupSteps: string[] = [];
  if (edit.kind === "replace" && edit.find !== undefined) {
    const kept = new Set(edit.replace.split("\n").map((line) => line.trim()));
    const removed = edit.find.split("\n").filter((line) => line.trim() !== "" && !kept.has(line.trim()));
    const word = removed.map((line) => SENSITIVE_WORD.exec(line)?.[1]?.toLowerCase()).map((found) => (found === undefined ? found : (SAYS[found] ?? found))).find((found) => found !== undefined);
    if (word) flags.push(`${label(edit.path)}: the fix removes a line that mentions "${word}". Check that you still have the protection you expect.`);
  }
  for (const match of edit.replace.matchAll(ENV_NAME)) {
    const name = (match[1] ?? match[2] ?? match[3]) as string;
    if (ctx.knownEnvVars.has(name)) continue;
    const step = `Add ${name} to your environment variables`;
    if (!setupSteps.includes(step)) {
      setupSteps.push(step);
      flags.push(`${label(edit.path)}: the fix uses a new environment variable, ${name}.`);
    }
  }
  return { flags, setupSteps };
}

export function guardEdits(edits: readonly FixEdit[], ctx: GuardContext): GuardResult {
  const refusals: string[] = [];
  const flags: string[] = [];
  const setupSteps: string[] = [];

  const paths = new Set(edits.map((edit) => edit.path));
  if (paths.size > MAX_FILES) refusals.push(`The fix changes ${paths.size} files. The most we allow is ${MAX_FILES}.`);
  if (ctx.changedLines > MAX_CHANGED_LINES) refusals.push(`The fix changes ${ctx.changedLines} lines. The most we allow is ${MAX_CHANGED_LINES}.`);

  for (const edit of edits) {
    const bad = refusePath(edit.path);
    if (bad) {
      refusals.push(bad);
      continue; // the rest of the checks assume a sane path
    }
    const migration = refuseMigration(edit, ctx);
    if (migration) refusals.push(migration);
    refusals.push(...refuseText(edit, ctx.files.get(edit.path)));
    const found = flagsFor(edit, ctx);
    flags.push(...found.flags);
    for (const step of found.setupSteps) if (!setupSteps.includes(step)) setupSteps.push(step);
  }
  return { refusals, flags, setupSteps };
}
