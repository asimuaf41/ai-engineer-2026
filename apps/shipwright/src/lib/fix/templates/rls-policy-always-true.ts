// rls.policy_always_true: a policy says "true", so it lets everyone through. The fix drops the open policies of the table and adds owner
// policies for the same actions. A table with plan / role / is_admin columns only gets a SELECT policy (see rls-disabled.ts).
import { policyIsOpen, buildSqlModel } from "../../audit/rules/sql-model.ts";
import type { FixNote } from "../types.ts";
import { columnsOf, grantsAccess, hasSensitiveColumns, isPlainName, migrationStatements, ownerCheck, ownerColumn, quoteIdent } from "./sql-read.ts";
import type { Template } from "./types.ts";

type Action = "select" | "insert" | "update" | "delete";
const ACTIONS: readonly Action[] = ["select", "insert", "update", "delete"];
const VERB: Record<Action, string> = { select: "read", insert: "add", update: "edit", delete: "delete" };

const POLICY_HEAD = /^create\s+policy\s+("(?:[^"]|"")+"|[A-Za-z_][\w$]*)\s+on\s+/i;

// What a policy is "for": the word after "for", or all four when it is not written ("for all" is the default). Only the part between
// the table and the first rule is read: a policy NAMED "read access for all users" can still be "for select".
function actionsOf(statementText: string): Action[] {
  const options = statementText.replace(POLICY_HEAD, "").replace(/"(?:[^"]|"")*"/g, '""').split(/\busing\b|\bwith\s+check\b/i)[0] ?? "";
  const word = /\bfor\s+(all|select|insert|update|delete)\b/i.exec(options)?.[1]?.toLowerCase();
  return word === undefined || word === "all" ? [...ACTIONS] : [word as Action];
}

const sentence = (items: readonly string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

export const rlsPolicyAlwaysTrue: Template = ({ finding, migrations, newMigrationPath }) => {
  const table = finding.symbol;
  if (finding.ruleId !== "rls.policy_always_true" || table === null || !isPlainName(table)) return null;

  const statements = migrationStatements(migrations);
  const columns = columnsOf(statements, table);
  const owner = ownerColumn(columns);
  if (owner === null || grantsAccess(table, columns)) return null;
  // With row level security off, policies do nothing: swapping them would leave the table open and look fixed.
  const model = buildSqlModel(migrations);
  if (model.tables.get(table)?.rls !== true) return null;

  // The policies of this table that are open. Quoted names keep their case; plain names are lower case (that is how Postgres reads them).
  const open = model.policies.filter((policy) => policy.table === table && policyIsOpen(policy));
  if (open.length === 0) return null;
  const wanted = new Set<Action>();
  for (const policy of open) {
    const created = [...statements].reverse().find((statement) => {
      const match = POLICY_HEAD.exec(statement.text);
      return match !== null && (match[1] as string).replace(/^"|"$/g, "").replace(/""/g, '"').toLowerCase() === policy.name.toLowerCase() && new RegExp(`\\bon\\s+(?:public\\s*\\.\\s*)?"?${table}"?(?![\\w$])`, "i").test(statement.text);
    });
    if (!created) return null;
    const actions = actionsOf(created.text);
    // "Anyone can read" on its own is often meant (a public page): replacing it with owner-only would break the app, so a person decides.
    if (actions.length === 1 && actions[0] === "select") return null;
    for (const action of actions) wanted.add(action);
  }

  const sensitive = hasSensitiveColumns(columns, owner);
  const actions = ACTIONS.filter((action) => wanted.has(action) && (!sensitive || action === "select"));
  if (actions.length === 0) return null; // for example a sensitive table whose only open policy is for updates: needs a human

  const check = ownerCheck(owner.name);
  const policyName = (action: Action) => `shipwright: ${owner.who} ${VERB[action]} own ${table}`;
  const create: Record<Action, string[]> = {
    select: [`create policy ${quoteIdent(policyName("select"))} on public.${table}`, `  for select to authenticated using (${check});`],
    insert: [`create policy ${quoteIdent(policyName("insert"))} on public.${table}`, `  for insert to authenticated with check (${check});`],
    update: [`create policy ${quoteIdent(policyName("update"))} on public.${table}`, "  for update to authenticated", `  using (${check}) with check (${check});`],
    delete: [`create policy ${quoteIdent(policyName("delete"))} on public.${table}`, `  for delete to authenticated using (${check});`],
  };

  const drops = open.map((policy) => `drop policy ${quoteIdent(policy.name)} on public.${table};`);
  const verbs = sentence(actions.map((action) => VERB[action]));
  const sql = [
    `-- Shipwright fix (rls.policy_always_true · ${table}): replace the "anyone" ${open.length === 1 ? "policy" : "policies"}.`,
    sensitive
      ? `-- Each signed-in user can read only their own ${table}. No change policy on purpose: ${table} has plan and role columns.`
      : `-- Each signed-in user can ${verbs} only their own ${table}.`,
    ...drops,
    "",
    ...actions.flatMap((action) => create[action]),
  ].join("\n");

  const undo = [...actions.map((action) => `drop policy ${quoteIdent(policyName(action))} on public.${table};`)];
  const note: FixNote = {
    whatWasWrong: `The access ${open.length === 1 ? "rule" : "rules"} on "${table}" never check who is asking, so anyone with your app's public key can read or change every row.`,
    whatWeChanged: `We remove the open ${open.length === 1 ? "rule" : "rules"} and add new ones: a signed-in person can ${verbs} only their own rows.`,
    risk: `Medium: screens that show other people's ${table} will come back empty, and anything that used the open rule (like a sign-up form before login) stops working.`,
    howToTest: [
      "Run the new migration on a test copy of your database.",
      `Sign in and ${actions.includes("insert") ? "add" : "open"} one of your own ${table}: it should work.`,
      `Sign in as someone else: they must not see or change your ${table}.`,
    ],
    howToUndo: "Revert this pull request, then run the undo SQL below. It removes the new rules; the old open rule would have to be added back by hand, because it was the problem.",
    setupSteps: ["Run the new migration on a test copy of your database before the real one."],
  };
  return { edits: [{ path: newMigrationPath, kind: "create", replace: `${sql}\n` }], note, risk: "medium", undoSql: `${undo.join("\n")}\n`, resolves: [finding.fingerprint] };
};
