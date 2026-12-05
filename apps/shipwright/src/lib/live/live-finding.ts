// The finding we save for a table that only the live database knows about (Day 17). Pure.
import { createHash } from "node:crypto";

export function liveFindingRow(table: string) {
  return {
    rule_id: "rls.disabled",
    area: "rls",
    severity: "critical",
    title: `The ${table} table has no row level security`.slice(0, 90),
    summary: `The ${table} table in your live database has no row level security. Your code audit did not flag it, but the live database has it open (for example a table made or changed in the Supabase dashboard).`.slice(0, 600),
    file_path: null,
    line: null,
    end_line: null,
    symbol: table.slice(0, 200),
    // Not the path (there is none): the table in the live database.
    fingerprint: createHash("sha256").update(`rls.disabled:live-database:${table}`).digest("hex"),
    detector: "live",
    confidence: "high",
    fix_hint: "Turn on row level security for this table and add a policy that only lets people reach their own rows.",
  };
}
