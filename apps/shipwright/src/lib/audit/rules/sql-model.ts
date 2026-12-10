// Reads every migration of a repo, in order, and remembers what matters for the database rules: which tables exist and whether row
// level security (RLS) is on, which policies and security-definer functions exist, which columns point to another table (foreign
// keys) and which columns have an index. Several migrations are read as one story: a table created in one file can get RLS (or an
// index) in a later one. Pure: no I/O.
//
// Only the public schema counts for tables (that is the one the Supabase API exposes). Names are case-insensitive unless quoted.
import { blankSqlBodies, joinLines, matchParen, rebuildLines, sqlStatements, type LineMap, type SqlStatement } from "./text.ts";
import type { RuleInputs } from "./types.ts";

export type Located = { path: string; line: number; endLine: number };
export type TableInfo = Located & { name: string; rls: boolean };
// usingExpr / checkExpr are the texts between the brackets of "using (...)" and "with check (...)" (null = the policy has none).
export type PolicyInfo = Located & { table: string; name: string; usingExpr: string | null; checkExpr: string | null; onlyServer: boolean };
export type FunctionInfo = Located & { name: string };
export type ForeignKey = Located & { table: string; column: string };

export type SqlModel = {
  tables: Map<string, TableInfo>;
  policies: PolicyInfo[];
  unsafeDefiners: Map<string, FunctionInfo>; // security definer functions with no "set search_path"
  foreignKeys: ForeignKey[];
  indexed: Set<string>; // "table.column": the column leads an index, a primary key or a unique constraint
  lines: Map<string, LineMap>; // the lines of each migration, for quotes
};

const ID = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][\w$]*)`;
const QNAME = String.raw`${ID}(?:\s*\.\s*${ID})?`;

const idName = (raw: string) => (raw.startsWith('"') ? raw.slice(1, -1).replace(/""/g, '"') : raw.toLowerCase());

function qname(raw: string): { schema: string | null; name: string } {
  const match = new RegExp(`^(${ID})(?:\\s*\\.\\s*(${ID}))?$`).exec(raw.trim());
  if (!match) return { schema: null, name: raw.trim().toLowerCase() };
  return match[2] === undefined ? { schema: null, name: idName(match[1] as string) } : { schema: idName(match[1] as string), name: idName(match[2]) };
}

// Only the public schema (or none written, which means public) is what the API exposes.
const publicTable = (raw: string): string | null => {
  const { schema, name } = qname(raw);
  return schema === null || schema === "public" ? name : null;
};

// Splits at commas that are not inside (), '' or "". Each piece keeps where it starts in `text`.
export function splitTopLevel(text: string): { text: string; start: number }[] {
  const pieces: { text: string; start: number }[] = [];
  let depth = 0;
  let from = 0;
  const push = (end: number) => {
    const raw = text.slice(from, end);
    const trimmed = raw.trim();
    if (trimmed !== "") pieces.push({ text: trimmed, start: from + (raw.length - raw.trimStart().length) });
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      const close = text.indexOf(ch, i + 1);
      i = close === -1 ? text.length : close;
    } else if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) {
      push(i);
      from = i + 1;
    }
  }
  push(text.length);
  return pieces;
}

// Where each line of a statement starts, worked out once per statement (a huge statement has many elements).
const lineStarts = new WeakMap<SqlStatement, number[]>();
function lineAt(statement: SqlStatement, index: number): number {
  let starts = lineStarts.get(statement);
  if (!starts) {
    starts = [];
    for (let i = statement.text.indexOf("\n"); i !== -1; i = statement.text.indexOf("\n", i + 1)) starts.push(i);
    lineStarts.set(statement, starts);
  }
  let lo = 0;
  let hi = starts.length; // count of newlines before `index`
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((starts[mid] as number) < index) lo = mid + 1;
    else hi = mid;
  }
  return statement.startLine + lo;
}

// Policies: is the rule open to everyone, and does it trust a field that users can edit?
export const policyIsOpen = (policy: PolicyInfo) => !policy.onlyServer && (isJustTrue(policy.usingExpr) || isJustTrue(policy.checkExpr));
export const policyTrustsUserMetadata = (policy: PolicyInfo) => /\buser_metadata\b|\braw_user_meta_data\b/i.test(`${policy.usingExpr ?? ""} ${policy.checkExpr ?? ""}`);

const RESERVED_AFTER_ADD = new Set(["constraint", "primary", "foreign", "unique", "check", "exclude"]);

// A column or constraint of a table: does it make a column indexed, or point to another table?
function readElement(model: SqlModel, path: string, statement: SqlStatement, table: string, element: string, offset: number): void {
  const where = (index: number): Located => {
    const line = lineAt(statement, offset + index);
    return { path, line, endLine: line };
  };
  const keyOf = (column: string) => `${table}.${idName(column)}`;

  const keyConstraint = new RegExp(`^(?:constraint\\s+${ID}\\s+)?(?:primary\\s+key|unique)\\b\\s*(?:nulls\\s+not\\s+distinct\\s*)?\\(\\s*(${ID})`, "i").exec(element);
  if (keyConstraint) {
    model.indexed.add(keyOf(keyConstraint[1] as string));
    return;
  }
  const foreign = new RegExp(`^(?:constraint\\s+${ID}\\s+)?foreign\\s+key\\s*\\(\\s*(${ID})[^)]*\\)\\s*references\\b`, "i").exec(element);
  if (foreign) {
    model.foreignKeys.push({ table, column: idName(foreign[1] as string), ...where(0) });
    return;
  }
  if (/^(?:constraint\s|check\b|exclude\b|like\b)/i.test(element)) return;

  const column = new RegExp(`^(${ID})\\s+`).exec(element);
  if (!column) return;
  const name = idName(column[1] as string);
  const code = blankSqlBodies(element); // words inside 'strings' (a default of 'unique') are not keywords
  if (/\bprimary\s+key\b/i.test(code) || /\bunique\b/i.test(code)) model.indexed.add(`${table}.${name}`);
  else if (new RegExp(`\\breferences\\s+${QNAME}`, "i").test(code)) model.foreignKeys.push({ table, column: name, ...where(0) });
}

function createTable(model: SqlModel, path: string, statement: SqlStatement): boolean {
  const match = new RegExp(`^create\\s+(?:unlogged\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?(${QNAME})\\s*\\(`, "i").exec(statement.text);
  if (!match) return false;
  const table = publicTable(match[1] as string);
  if (table === null) return true;
  if (!model.tables.has(table)) model.tables.set(table, { name: table, path, line: statement.startLine, endLine: statement.endLine, rls: false });

  const open = match[0].length - 1;
  const close = matchParen(statement.text, open);
  const body = statement.text.slice(open + 1, close === -1 ? undefined : close);
  for (const piece of splitTopLevel(body)) readElement(model, path, statement, table, piece.text, open + 1 + piece.start);
  return true;
}

function alterTable(model: SqlModel, path: string, statement: SqlStatement): boolean {
  const match = new RegExp(`^alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(${QNAME})\\s+([\\s\\S]+)$`, "i").exec(statement.text);
  if (!match) return false;
  const table = publicTable(match[1] as string);
  if (table === null) return true;
  const rest = match[2] as string;
  const restStart = statement.text.length - rest.length;

  // enable / disable row level security, in the order written (the last one wins)
  for (const change of rest.matchAll(/\b(enable|disable)\s+row\s+level\s+security\b/gi)) {
    const info = model.tables.get(table);
    if (info) info.rls = (change[1] as string).toLowerCase() === "enable";
  }

  for (const action of splitTopLevel(rest)) {
    const offset = restStart + action.start;
    const addColumn = new RegExp(`^add\\s+(?:column\\s+)?(?:if\\s+not\\s+exists\\s+)?(${ID})\\s+[\\s\\S]*$`, "i").exec(action.text);
    if (addColumn && !RESERVED_AFTER_ADD.has((addColumn[1] as string).toLowerCase())) {
      readElement(model, path, statement, table, action.text.replace(/^add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?/i, ""), offset);
      continue;
    }
    const constraint = /^add\s+([\s\S]+)$/i.exec(action.text);
    if (constraint) readElement(model, path, statement, table, constraint[1] as string, offset);
  }
  return true;
}

function createIndex(model: SqlModel, statement: SqlStatement): boolean {
  const match = new RegExp(
    `^create\\s+(?:unique\\s+)?index\\s+(?:concurrently\\s+)?(?:if\\s+not\\s+exists\\s+)?(?:(?!on\\s)${ID}\\s+)?on\\s+(?:only\\s+)?(${QNAME})\\s*(?:using\\s+\\w+\\s*)?\\(\\s*(${ID})(?=\\s*(?:,|\\)|asc\\b|desc\\b|nulls\\b|[A-Za-z_]))`,
    "i",
  ).exec(statement.text);
  if (!match) return false;
  const table = publicTable(match[1] as string);
  // A word followed by "(" is a function call (lower(email)), not a column: the lookahead above already refuses it.
  if (table !== null) model.indexed.add(`${table}.${idName(match[2] as string)}`);
  return true;
}

function dropTable(model: SqlModel, statement: SqlStatement): boolean {
  const match = /^drop\s+table\s+(?:if\s+exists\s+)?([\s\S]+?)(?:\s+(?:cascade|restrict))?$/i.exec(statement.text);
  if (!match) return false;
  for (const name of (match[1] as string).split(",")) {
    const table = publicTable(name);
    if (table === null) continue;
    model.tables.delete(table);
    model.policies = model.policies.filter((policy) => policy.table !== table);
    model.foreignKeys = model.foreignKeys.filter((fk) => fk.table !== table);
    for (const key of [...model.indexed]) if (key.startsWith(`${table}.`)) model.indexed.delete(key);
  }
  return true;
}

// A clause like "using ( … )": the text between the brackets, or null if the policy has none.
function clauseOf(text: string, keyword: RegExp): string | null {
  const match = keyword.exec(text);
  if (!match) return null;
  const open = match.index + match[0].length - 1;
  const close = matchParen(text, open);
  return text.slice(open + 1, close === -1 ? undefined : close);
}

const isJustTrue = (expression: string | null) => expression !== null && /^[\s(]*true[\s)]*$/i.test(expression);

// What a policy says after its name and table: the two clauses, and who it is for (null = the text does not say, e.g. "alter policy").
function readPolicyRest(rest: string): { using: string | null; check: string | null; onlyServer: boolean | null } {
  const header = rest.split(/\b(?:using|with\s+check)\b/i)[0] ?? "";
  const roleText = /\bto\s+([\s\S]+)$/i.exec(header)?.[1];
  const roles = roleText?.split(",").map((role) => role.trim().replace(/"/g, "").toLowerCase()) ?? [];
  return {
    using: clauseOf(rest, /\busing\s*\(/i),
    check: clauseOf(rest, /\bwith\s+check\s*\(/i),
    // service_role skips RLS anyway, so a policy only for it is not an open door
    onlyServer: roleText === undefined ? null : roles.length > 0 && roles.every((role) => role === "service_role"),
  };
}

function createPolicy(model: SqlModel, path: string, statement: SqlStatement): boolean {
  const match = new RegExp(`^create\\s+policy\\s+(${ID})\\s+on\\s+(${QNAME})([\\s\\S]*)$`, "i").exec(statement.text);
  if (!match) return false;
  const table = publicTable(match[2] as string);
  if (table === null) return true;
  const parsed = readPolicyRest(match[3] as string);
  model.policies.push({
    table,
    name: idName(match[1] as string),
    path,
    line: statement.startLine,
    endLine: statement.endLine,
    usingExpr: parsed.using,
    checkExpr: parsed.check,
    onlyServer: parsed.onlyServer ?? false,
  });
  return true;
}

// "alter policy name on table using (...)": the clauses that are written replace the old ones.
function alterPolicy(model: SqlModel, statement: SqlStatement): boolean {
  const match = new RegExp(`^alter\\s+policy\\s+(${ID})\\s+on\\s+(${QNAME})([\\s\\S]*)$`, "i").exec(statement.text);
  if (!match) return false;
  const name = idName(match[1] as string);
  const table = publicTable(match[2] as string);
  const parsed = readPolicyRest(match[3] as string);
  for (const policy of model.policies) {
    if (policy.name !== name || policy.table !== table) continue;
    if (parsed.using !== null) policy.usingExpr = parsed.using;
    if (parsed.check !== null) policy.checkExpr = parsed.check;
    if (parsed.onlyServer !== null) policy.onlyServer = parsed.onlyServer;
  }
  return true;
}

// Functions are told apart by schema and name (the arguments are not looked at: an overload with the same name counts as the same).
const functionKey = (raw: string) => {
  const { schema, name } = qname(raw);
  return { key: `${schema ?? "public"}.${name}`, name };
};

function createFunction(model: SqlModel, path: string, statement: SqlStatement): boolean {
  const match = new RegExp(`^create\\s+(?:or\\s+replace\\s+)?function\\s+(${QNAME})\\s*\\(`, "i").exec(statement.text);
  if (!match) return false;
  const { key, name } = functionKey(match[1] as string);
  const header = blankSqlBodies(statement.text);
  if (/\bsecurity\s+definer\b/i.test(header) && !/\bset\s+search_path\b/i.test(header)) {
    model.unsafeDefiners.set(key, { name, path, line: statement.startLine, endLine: statement.endLine });
  } else {
    model.unsafeDefiners.delete(key); // replaced by a safe version
  }
  return true;
}

function alterFunction(model: SqlModel, statement: SqlStatement): boolean {
  const match = new RegExp(`^alter\\s+function\\s+(${QNAME})\\b([\\s\\S]*)$`, "i").exec(statement.text);
  if (!match) return false;
  if (/\bset\s+search_path\b/i.test(blankSqlBodies(match[2] as string))) model.unsafeDefiners.delete(functionKey(match[1] as string).key);
  return true;
}

function dropFunction(model: SqlModel, statement: SqlStatement): boolean {
  const match = new RegExp(`^drop\\s+function\\s+(?:if\\s+exists\\s+)?(${QNAME})\\b`, "i").exec(statement.text);
  if (!match) return false;
  model.unsafeDefiners.delete(functionKey(match[1] as string).key);
  return true;
}

function dropPolicy(model: SqlModel, statement: SqlStatement): boolean {
  const match = new RegExp(`^drop\\s+policy\\s+(?:if\\s+exists\\s+)?(${ID})\\s+on\\s+(${QNAME})`, "i").exec(statement.text);
  if (!match) return false;
  const name = idName(match[1] as string);
  const table = publicTable(match[2] as string);
  model.policies = model.policies.filter((policy) => !(policy.name === name && policy.table === table));
  return true;
}

export function buildSqlModel(inputs: RuleInputs): SqlModel {
  const model: SqlModel = { tables: new Map(), policies: [], unsafeDefiners: new Map(), foreignKeys: [], indexed: new Set(), lines: new Map() };
  const migrations = inputs.files.filter((file) => file.kind === "migration").map((file) => file.path).sort();
  for (const path of migrations) {
    const lines = rebuildLines(inputs.chunksByPath.get(path));
    if (lines.size === 0) continue;
    model.lines.set(path, lines);
    // Each handler returns true when the statement was its kind; the first that does handles it.
    const handlers: ((statement: SqlStatement) => boolean)[] = [
      (s) => createTable(model, path, s),
      (s) => alterTable(model, path, s),
      (s) => createIndex(model, s),
      (s) => dropTable(model, s),
      (s) => createPolicy(model, path, s),
      (s) => dropPolicy(model, s),
      (s) => alterPolicy(model, s),
      (s) => createFunction(model, path, s),
      (s) => alterFunction(model, s),
      (s) => dropFunction(model, s),
    ];
    for (const statement of sqlStatements(joinLines(lines))) handlers.some((handle) => handle(statement));
  }
  return model;
}
