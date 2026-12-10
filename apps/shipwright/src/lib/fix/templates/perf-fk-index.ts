// perf.missing_fk_index: a column that points at another table has no index, so every lookup by it reads the whole table.
// The rule makes one finding per column, so the fix adds the index for EVERY column that is missing one (one migration, one review).
// `create index if not exists` is safe to run twice.
import { buildSqlModel } from "../../audit/rules/sql-model.ts";
import { perfFindings } from "../../audit/rules/perf-sql.ts";
import type { FixNote } from "../types.ts";
import { isPlainName } from "./sql-read.ts";
import type { Template } from "./types.ts";

const MAX_NAME = 63; // the longest name Postgres keeps

export const perfFkIndex: Template = ({ finding, migrations, newMigrationPath }) => {
  if (finding.ruleId !== "perf.missing_fk_index") return null;
  const missing = perfFindings(buildSqlModel(migrations));
  if (!missing.some((item) => item.fingerprint === finding.fingerprint)) return null; // already fixed in the code we read

  const lines: string[] = [];
  const undo: string[] = [];
  const symbols: string[] = [];
  const used = new Set<string>();
  for (const item of missing) {
    const [table, column] = (item.symbol ?? "").split(".");
    if (!table || !column || !isPlainName(table) || !isPlainName(column)) return null;
    const index = `${table}_${column}_idx`.slice(0, MAX_NAME);
    if (used.has(index)) return null; // two columns cut to the same name: "if not exists" would silently skip the second one
    used.add(index);
    lines.push(`create index if not exists ${index} on public.${table} (${column});`);
    undo.push(`drop index if exists public.${index};`);
    symbols.push(`${table}.${column}`);
  }

  const sql = [
    `-- Shipwright fix (perf.missing_fk_index · ${symbols.join(", ")}).`,
    "-- On a table with millions of rows, run this at a quiet time: it blocks writes while it builds.",
    ...lines,
  ].join("\n");
  const note: FixNote = {
    whatWasWrong: `${symbols.length === 1 ? `"${symbols[0]}" points` : `${symbols.length} columns (${symbols.join(", ")}) point`} to another table, but nothing helps the database find rows by ${symbols.length === 1 ? "it" : "them"}. It is fine with a few rows and slows down as your data grows.`,
    whatWeChanged: `We add ${symbols.length === 1 ? "an index" : "indexes"} for ${symbols.length === 1 ? "that column" : "those columns"}, like the index at the back of a book. Nothing else changes.`,
    risk: "Low: building an index briefly blocks writes to the table. On a big table, run it at a quiet time.",
    howToTest: ["Run the new migration on a test copy of your database.", "Open the pages that list or filter by these columns: they should work as before, and faster."],
    howToUndo: "Revert this pull request, then run the undo SQL below (reverting a pull request does not undo a migration that already ran).",
    setupSteps: ["Run the new migration at a quiet time if the table has millions of rows."],
  };
  return {
    edits: [{ path: newMigrationPath, kind: "create", replace: `${sql}\n` }],
    note,
    risk: "low",
    undoSql: `${undo.join("\n")}\n`,
    resolves: missing.map((item) => item.fingerprint),
  };
};
