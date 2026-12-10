// rls.definer_no_search_path: a function that runs with its owner's power ("security definer") does not pin its search_path, so a
// stranger who can create objects could trick it into running their code. The fix pins search_path = ''. That is only safe when the
// body already writes every table and function with its schema (public.profiles, auth.uid): otherwise the function would stop working,
// so the template says "null" and the AI plan decides.
import { matchParen } from "../../audit/rules/text.ts";
import type { FixNote } from "../types.ts";
import { isPlainName, migrationStatements } from "./sql-read.ts";
import type { Template } from "./types.ts";

// Words that can be followed by "(" and are not functions we would have to qualify, or that always live in pg_catalog (found first
// even with an empty search_path).
const BUILT_IN = new Set(
  "and or not in exists any all some array row values select from where when then else case end as on using with check cast coalesce nullif greatest least count sum min max avg now lower upper trim length substring replace concat to_char to_jsonb jsonb_build_object jsonb_build_array jsonb_typeof json_build_object row_to_json array_agg string_agg unnest generate_series gen_random_uuid random md5 date_trunc extract abs round floor ceil left right position exists returning set values into limit offset order group by having over partition filter distinct union intersect except lateral".split(" "),
);

// Types that live in pg_catalog, which is always searched, even with an empty search_path.
const BUILT_IN_TYPES = new Set(
  "bool boolean int int2 int4 int8 integer smallint bigint numeric decimal real float4 float8 double text varchar char character bpchar uuid json jsonb date time timetz timestamp timestamptz interval bytea inet cidr macaddr oid regclass regproc regtype name serial bigserial void record trigger".split(" "),
);

type Signature = { qualifiedName: string; args: string; body: string };

function readFunction(statementText: string, name: string): Signature | null {
  const head = new RegExp(`^create\\s+(?:or\\s+replace\\s+)?function\\s+((?:(${"[a-z_][a-z0-9_$]*"})\\s*\\.\\s*)?(${"[a-z_][a-z0-9_$]*"}))\\s*\\(`, "i").exec(statementText);
  if (!head || (head[3] as string).toLowerCase() !== name) return null;
  const open = head[0].length - 1;
  const close = matchParen(statementText, open);
  if (close === -1) return null;
  const body = /\$([A-Za-z_]*)\$([\s\S]*?)\$\1\$/.exec(statementText.slice(close))?.[2];
  if (body === undefined) return null;
  const schema = head[2] ? (head[2] as string).toLowerCase() : "public";
  return { qualifiedName: `${schema}.${name}`, args: statementText.slice(open + 1, close), body };
}

// The argument TYPES, the way "alter function" wants them: "p_id uuid, p_note text default ''" -> "uuid, text".
function argumentTypes(args: string): string | null {
  if (args.trim() === "") return "";
  const types: string[] = [];
  let depth = 0;
  let piece = "";
  const pieces: string[] = [];
  for (const ch of args) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      pieces.push(piece);
      piece = "";
    } else piece += ch;
  }
  pieces.push(piece);
  for (const raw of pieces) {
    const noDefault = raw.split(/\s+default\s+|\s*=\s*/i)[0]?.trim() ?? "";
    const withoutMode = noDefault.replace(/^(?:in|out|inout|variadic)\s+/i, "");
    if (/^out\s/i.test(noDefault)) continue; // OUT arguments are not part of the call signature
    const words = withoutMode.split(/\s+/);
    const type = words.length === 1 ? words[0] : words.slice(1).join(" ");
    if (!type || !/^[a-z_][a-z0-9_ .\[\]()]*$/i.test(type)) return null;
    types.push(type);
  }
  return types.join(", ");
}

// "from public.a, b": only the first name is checked by the patterns below, so a list is left to a person.
function hasTableList(code: string): boolean {
  for (const match of code.matchAll(/\bfrom\b/gi)) {
    let depth = 0;
    const rest = code.slice((match.index ?? 0) + match[0].length);
    for (const token of rest.matchAll(/[(),;]|\b(?:where|group|order|limit|returning|union|into|loop|window|having|intersect|except)\b/gi)) {
      if (token[0] === "(") depth += 1;
      else if (token[0] === ")") {
        if (depth === 0) break;
        depth -= 1;
      } else if (depth === 0) {
        if (token[0] === ",") return true;
        break;
      }
    }
  }
  return false;
}

const isKnownType = (name: string, dot: string | undefined) => dot !== undefined || BUILT_IN_TYPES.has(name.toLowerCase());

// "declare v app_role;" and "cast(x as app_role)" need the type's schema too.
function hasUnqualifiedType(code: string): boolean {
  for (const block of code.matchAll(/\bdeclare\b([\s\S]*?)\bbegin\b/gi)) {
    for (const line of (block[1] as string).split(";")) {
      if (line.trim() === "") continue;
      const type = /^\s*[a-z_][\w$]*\s+(?:constant\s+)?([a-z_][\w$]*)(\s*\.)?/i.exec(line);
      if (!type || !isKnownType(type[1] as string, type[2])) return true;
    }
  }
  for (const match of code.matchAll(/\bcast\s*\([^;]*?\bas\s+([a-z_][\w$]*)(\s*\.)?/gi)) {
    if (!isKnownType(match[1] as string, match[2])) return true;
  }
  return false;
}

// The operators that live in pg_catalog and that we expect in an ordinary body. An extension's operator (pgvector's "<=>") would not be
// found with an empty search_path.
const BUILT_IN_OPERATORS = new Set(["=", "<>", "!=", "<", ">", "<=", ">=", "+", "-", "*", "/", "%", "||", ":=", "::", "->", "->>", "#>", "#>>", "@>", "<@", "=>"]);

// Things the name patterns below cannot follow: quoted names, dynamic SQL, and statements that take a table name in another place.
function hasUnreadable(code: string): boolean {
  if (/"|\b(?:execute|truncate|only|lock|copy|merge|refresh|analyze|vacuum|reindex|alter|create|drop|grant|revoke)\b/i.test(code)) return true;
  return [...code.matchAll(/[+\-*/<>=~!@#%^&|`?:]+/g)].some((match) => !BUILT_IN_OPERATORS.has(match[0]));
}

// Every table or function the body mentions by schema ("public.profiles"), in order of appearance, or null when something is not qualified.
function qualifiedNames(body: string): string[] | null {
  const code = body.replace(/'(?:[^']|'')*'/g, "''").replace(/--[^\n]*/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
  const found: { at: number; name: string }[] = [];
  const named = String.raw`([a-z_][a-z0-9_$]*)`;
  if (hasTableList(code) || hasUnreadable(code) || /\bdelete\s+from\b[^;]*\busing\b/i.test(code) || hasUnqualifiedType(code)) return null;

  for (const match of code.matchAll(new RegExp(String.raw`\b(?:from|join|update|into|table)\s+(?!\()${named}(\s*\.\s*${named})?`, "gi"))) {
    if (match[2] === undefined) {
      if (/^(?:set|only|select|values|lateral)$/i.test(match[1] as string)) continue; // "update set", "from lateral": not a table name
      return null; // a table written without its schema
    }
    found.push({ at: match.index ?? 0, name: `${match[1]}.${(match[2] as string).replace(/^\s*\.\s*/, "")}`.toLowerCase() });
  }
  for (const match of code.matchAll(new RegExp(String.raw`\b${named}\s*\.\s*${named}\s*\(`, "gi"))) {
    found.push({ at: match.index ?? 0, name: `${match[1]}.${match[2]}`.toLowerCase() });
  }
  for (const match of code.matchAll(new RegExp(String.raw`(?<![\w$.])${named}\s*\(`, "gi"))) {
    const word = (match[1] as string).toLowerCase();
    if (!BUILT_IN.has(word)) return null; // a function written without its schema
  }
  // A type written without its schema (::app_role, x%rowtype) would not be found any more.
  if (/%\s*(?:row)?type\b/i.test(code)) return null;
  for (const match of code.matchAll(new RegExp(String.raw`::\s*${named}(\s*\.)?`, "gi"))) {
    if (match[2] === undefined && !BUILT_IN_TYPES.has((match[1] as string).toLowerCase())) return null;
  }
  found.sort((a, b) => a.at - b.at);
  return [...new Set(found.map((item) => item.name))];
}

export const rlsDefinerSearchPath: Template = ({ finding, migrations, newMigrationPath }) => {
  const name = finding.symbol?.toLowerCase() ?? null;
  if (finding.ruleId !== "rls.definer_no_search_path" || name === null || !isPlainName(name)) return null;

  const created = [...migrationStatements(migrations)].reverse().find((statement) => readFunction(statement.text, name) !== null);
  if (!created) return null;
  const fn = readFunction(created.text, name);
  if (fn === null) return null;
  const types = argumentTypes(fn.args);
  const names = qualifiedNames(fn.body);
  if (types === null || names === null) return null;

  const signature = `${fn.qualifiedName}(${types})`;
  const sql = [
    `-- Shipwright fix (rls.definer_no_search_path · ${name}): pin the search_path.`,
    names.length > 0 ? `-- The body already uses schema-qualified names (${names.join(", ")}), so '' is safe.` : "-- The body names no table or function without its schema, so '' is safe.",
    `alter function ${signature} set search_path = '';`,
  ].join("\n");

  const note: FixNote = {
    whatWasWrong: `The function "${name}" runs with extra power, and it does not say which schemas it trusts. Someone who can create objects in your database could trick it into running their own code with that power.`,
    whatWeChanged: `We tell the function to trust only fully named things (like ${names[0] ?? "public.table"}). Its code already names everything in full, so it keeps working the same way.`,
    risk: "Low: the function's code already uses full names, so nothing should change when it runs.",
    howToTest: ["Run the new migration on a test copy of your database.", `Use the feature that calls "${name}": it should behave as before.`],
    howToUndo: "Revert this pull request, then run the undo SQL below (reverting a pull request does not undo a migration that already ran).",
    setupSteps: ["Run the new migration on a test copy of your database before the real one."],
  };
  return { edits: [{ path: newMigrationPath, kind: "create", replace: `${sql}\n` }], note, risk: "low", undoSql: `alter function ${signature} reset search_path;\n`, resolves: [finding.fingerprint] };
};
