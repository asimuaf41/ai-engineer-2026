// rls.disabled: a table has no row level security. The fix turns it on and adds the owner policy that goes with it (RLS on with no
// policy would make every page of the app empty). A table that has plan / role / is_admin columns only gets a SELECT policy:
// "update my own row" would let people make themselves pro or admin.
import { buildSqlModel } from "../../audit/rules/sql-model.ts";
import type { FixEdit, FixNote } from "../types.ts";
import { columnsOf, grantsAccess, hasSensitiveColumns, isPlainName, migrationStatements, ownerCheck, ownerColumn, quoteIdent, singular } from "./sql-read.ts";
import type { Template, TemplateResult } from "./types.ts";

export const rlsDisabled: Template = ({ finding, migrations, newMigrationPath }) => {
  const table = finding.symbol;
  if (finding.ruleId !== "rls.disabled" || table === null || !isPlainName(table)) return null;
  const columns = columnsOf(migrationStatements(migrations), table);
  const owner = ownerColumn(columns);
  if (owner === null) return null; // no owner column we can trust: the AI plan decides
  if (grantsAccess(table, columns)) return null; // a row here says what someone paid for or may reach: a person decides

  // A policy that already exists on the table would go live the moment RLS is turned on (it may be an open one): a person decides.
  if (buildSqlModel(migrations).policies.some((policy) => policy.table === table)) return null;

  const sensitive = hasSensitiveColumns(columns, owner);
  const one = singular(table);
  const check = ownerCheck(owner.name);
  const head = `-- Shipwright fix (rls.disabled · ${table}): turn on Row Level Security.`;
  const body: string[] = [`alter table public.${table} enable row level security;`, ""];
  const undo: string[] = [];

  if (sensitive) {
    const name = `shipwright: ${owner.who} read own ${one}`;
    body.unshift(
      head,
      `-- Signed-in users can read only their own ${one}. No update policy on purpose:`,
      `-- ${table} has plan and role columns, and a user must never edit those.`,
    );
    body.push(`create policy ${quoteIdent(name)} on public.${table}`, "  for select to authenticated", `  using (${check});`);
    undo.push(`drop policy ${quoteIdent(name)} on public.${table};`);
  } else {
    body.unshift(head, `-- Signed-in users can read, add, edit and delete only their own ${table}.`);
    const names = { select: `shipwright: ${owner.who} read own ${table}`, insert: `shipwright: ${owner.who} add own ${table}`, update: `shipwright: ${owner.who} edit own ${table}`, delete: `shipwright: ${owner.who} delete own ${table}` };
    body.push(
      `create policy ${quoteIdent(names.select)} on public.${table}`,
      `  for select to authenticated using (${check});`,
      `create policy ${quoteIdent(names.insert)} on public.${table}`,
      `  for insert to authenticated with check (${check});`,
      `create policy ${quoteIdent(names.update)} on public.${table}`,
      "  for update to authenticated",
      `  using (${check}) with check (${check});`,
      `create policy ${quoteIdent(names.delete)} on public.${table}`,
      `  for delete to authenticated using (${check});`,
    );
    for (const name of Object.values(names)) undo.push(`drop policy ${quoteIdent(name)} on public.${table};`);
  }

  const sql = `${body.join("\n")}\n`;
  const undoSql = `${undo.join("\n")}\nalter table public.${table} disable row level security;\n`;
  const edits: FixEdit[] = [{ path: newMigrationPath, kind: "create", replace: sql }];
  const note: FixNote = {
    whatWasWrong: `Anyone who has your app's public key could read, change or delete every row in "${table}", because the table has no row-level protection.`,
    whatWeChanged: sensitive
      ? `We turn the lock on for "${table}" and add one rule: a signed-in person can read only their own ${one}. Nobody can edit it from the browser.`
      : `We turn the lock on for "${table}" and add rules so a signed-in person can read, add, edit and delete only their own rows.`,
    risk: `Medium: screens that show other people's ${table} will come back empty, and changes to "${table}" now have to come from your own server code (using the secret key), not from the browser.`,
    howToTest: [
      "Run the new migration on a test copy of your database.",
      `Sign in and open a page that shows your own ${one}: it should still work.`,
      `Sign in as someone else and try to see another person's ${one}: it should be empty.`,
    ],
    howToUndo: "Revert this pull request, then run the undo SQL below in your Supabase SQL editor (reverting a pull request does not undo a migration that already ran).",
    setupSteps: ["Run the new migration on a test copy of your database before the real one."],
  };
  const result: TemplateResult = { edits, note, risk: "medium", undoSql, resolves: [finding.fingerprint] };
  return result;
};
