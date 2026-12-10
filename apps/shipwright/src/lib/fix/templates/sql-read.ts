// Reads what a template needs from the migrations: the columns of a table, the text of a policy, the text of a function. Pure.
// Only plain, unquoted lower-case names are understood. Anything else makes the template say "null" (the AI plan) instead of guessing.
import { splitTopLevel } from "../../audit/rules/sql-model.ts";
import { joinLines, matchParen, rebuildLines, sqlStatements, type SqlStatement } from "../../audit/rules/text.ts";
import type { RuleInputs } from "../../audit/rules/types.ts";

export type MigrationStatement = SqlStatement & { path: string };

const NAME = String.raw`[a-z_][a-z0-9_$]*`;
// Words SQL reserves: a table or column with one of these names must be written in quotes, and our templates write names plainly,
// so they leave it to a person instead of producing broken SQL.
const RESERVED = new Set(
  "all analyse analyze and any array as asc asymmetric both case cast check collate column constraint create current_catalog current_date current_role current_time current_timestamp current_user default deferrable desc distinct do else end except false fetch for foreign from grant group having in initially intersect into lateral leading limit localtime localtimestamp not null offset on only or order placing primary references returning select session_user some symmetric system_user table then to trailing true union unique user using variadic when where window with".split(" "),
);
export const isPlainName = (value: string) => new RegExp(`^${NAME}$`).test(value) && !RESERVED.has(value);

// Every statement of every migration, in migration order.
export function migrationStatements(inputs: RuleInputs): MigrationStatement[] {
  const paths = inputs.files.filter((file) => file.kind === "migration").map((file) => file.path).sort();
  const out: MigrationStatement[] = [];
  for (const path of paths) {
    const lines = rebuildLines(inputs.chunksByPath.get(path));
    if (lines.size === 0) continue;
    for (const statement of sqlStatements(joinLines(lines))) out.push({ ...statement, path });
  }
  return out;
}

export type Column = { name: string; type: string; references: string | null }; // references: "auth.users" or "public.profiles"

const stripSchema = (raw: string) => raw.replace(/"/g, "").trim().toLowerCase();

function readColumn(element: string): Column | null {
  if (/^(?:constraint|primary|unique|foreign|check|exclude|like)\b/i.test(element)) return null;
  const match = new RegExp(`^(${NAME})\\s+([a-z_][a-z0-9_ ]*?)(?=\\s|,|$)`, "i").exec(element);
  if (!match) return null;
  const refs = /\breferences\s+((?:"?[A-Za-z_][\w$]*"?\s*\.\s*)?"?[A-Za-z_][\w$]*"?)/i.exec(element);
  const references = refs ? stripSchema(refs[1] as string).replace(/\s+/g, "") : null;
  return { name: (match[1] as string).toLowerCase(), type: (match[2] as string).toLowerCase(), references };
}

function removeColumn(columns: Column[], name: string): void {
  const at = columns.findIndex((column) => column.name === name.toLowerCase());
  if (at !== -1) columns.splice(at, 1);
}

// The columns of a public table: the ones in "create table" plus the ones added later with "alter table ... add column".
export function columnsOf(statements: readonly MigrationStatement[], table: string): Column[] {
  const columns: Column[] = [];
  const create = new RegExp(`^create\\s+(?:unlogged\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?(?:public\\s*\\.\\s*)?"?${table}"?\\s*\\(`, "i");
  const alter = new RegExp(`^alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(?:public\\s*\\.\\s*)?"?${table}"?\\s+([\\s\\S]+)$`, "i");
  for (const statement of statements) {
    const made = create.exec(statement.text);
    if (made) {
      const open = made[0].length - 1;
      const close = matchParen(statement.text, open);
      for (const piece of splitTopLevel(statement.text.slice(open + 1, close === -1 ? undefined : close))) {
        const column = readColumn(piece.text);
        if (column) columns.push(column);
      }
      continue;
    }
    const altered = alter.exec(statement.text);
    if (!altered) continue;
    for (const action of splitTopLevel(altered[1] as string)) {
      const add = /^add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?([\s\S]+)$/i.exec(action.text);
      const column = add ? readColumn(add[1] as string) : null;
      if (column) {
        columns.push(column);
        continue;
      }
      // A column that was dropped, renamed or changed later is not what the first "create table" said.
      const drop = new RegExp(`^drop\\s+(?:column\\s+)?(?:if\\s+exists\\s+)?"?(${NAME})"?`, "i").exec(action.text);
      if (drop && !/^drop\s+(?:constraint|default|not|identity|expression)\b/i.test(action.text)) removeColumn(columns, drop[1] as string);
      const rename = new RegExp(`^rename\\s+(?:column\\s+)?"?(${NAME})"?\\s+to\\s+"?(${NAME})"?`, "i").exec(action.text);
      const target = rename ? columns.find((candidate) => candidate.name === (rename[1] as string).toLowerCase()) : undefined;
      if (rename && target) target.name = (rename[2] as string).toLowerCase();
      const retype = new RegExp(`^alter\\s+(?:column\\s+)?"?(${NAME})"?\\s+(?:set\\s+data\\s+)?type\\s+([a-z_][a-z0-9_]*)`, "i").exec(action.text);
      const retyped = retype ? columns.find((candidate) => candidate.name === (retype[1] as string).toLowerCase()) : undefined;
      if (retype && retyped) retyped.type = (retype[2] as string).toLowerCase();
    }
  }
  return columns;
}

// Columns that decide what a person IS or may do. A table that has one never gets an update policy from us:
// "update my own row" would let people make themselves pro or admin.
export const SENSITIVE_COLUMNS = [
  "plan", "role", "roles", "permissions", "tier", "credits", "balance", "banned", "subscription_status",
  "is_admin", "is_pro", "is_premium", "is_staff", "is_superuser", "is_verified", "is_banned", "is_owner",
] as const;
// A profile (its own id is the auth user) is also treated as sensitive: it is the table that tends to hold plans and roles.
export const hasSensitiveColumns = (columns: readonly Column[], owner: OwnerColumn | null = null) =>
  owner?.name === "id" || columns.some((column) => (SENSITIVE_COLUMNS as readonly string[]).includes(column.name) || column.name.startsWith("stripe_"));

// Tables where the row itself IS the access or money: a subscription, a membership, an order. "Add or edit my own row" would let people give
// themselves a paid plan or join any team, and column names do not always show it, so we write no policy at all.
const ACCESS_TABLE = /(?:^|_)(?:subscriptions?|memberships?|members|invoices?|payments?|purchases?|entitlements?|licen[cs]es?|invitations?|invites|roles?|permissions?|wallets?|billing|customers?|credits|balances?|orders|transactions|(?:team|org|organi[sz]ation|workspace|tenant|project)_users?)(?:_|$)/;
// Money, and columns that say which team a row belongs to ("edit my own row" would let people move it into any team).
const ACCESS_COLUMNS = ["price_id", "subscription_id", "amount", "total", "price", "paid", "paid_at", "team_id", "org_id", "organization_id", "workspace_id", "tenant_id", "account_id"];
export const grantsAccess = (table: string, columns: readonly Column[]) =>
  // A table whose own id is the user is a profile, even when it is called "members": it gets the read-only policy instead.
  (ACCESS_TABLE.test(table) && ownerColumn(columns)?.name !== "id") || columns.some((column) => ACCESS_COLUMNS.includes(column.name));

// Who owns a row. A uuid column "id" that points at auth.users (a profile), or user_id / owner_id / author_id / created_by that points at
// auth.users or at profiles(id). The first one found, in that order. null when there is none: we do not guess.
const OWNER_ORDER = ["id", "user_id", "owner_id", "author_id", "created_by"] as const;
export type OwnerColumn = { name: (typeof OWNER_ORDER)[number]; who: string };
const WHO: Record<OwnerColumn["name"], string> = { id: "users", user_id: "users", owner_id: "owners", author_id: "authors", created_by: "creators" };

export function ownerColumn(columns: readonly Column[]): OwnerColumn | null {
  for (const name of OWNER_ORDER) {
    const column = columns.find((candidate) => candidate.name === name);
    if (!column || column.type !== "uuid" || column.references === null) continue;
    const target = column.references.replace(/^public\./, "");
    const ok = name === "id" ? target === "auth.users" : target === "auth.users" || target === "profiles";
    if (ok) return { name, who: WHO[name] };
  }
  return null;
}

export const quoteIdent = (value: string) => `"${value.replace(/"/g, '""')}"`;

// "profiles" -> "profile", "categories" -> "category", "address" -> "address"
export function singular(word: string): string {
  if (word.endsWith("ies") && word.length > 3) return `${word.slice(0, -3)}y`;
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

export const ownerCheck = (column: string) => `(select auth.uid()) = ${column}`;

export const migrationLabel = (path: string) => path.split("/").at(-1) ?? path;
