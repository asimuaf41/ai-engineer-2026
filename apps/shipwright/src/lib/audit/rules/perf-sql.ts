// Speed rule: a column that points to another table (a foreign key) but has no index. Pure.
import type { Finding } from "../schema.ts";
import type { SqlModel } from "./sql-model.ts";
import { makeFinding, quoteOf } from "./text.ts";

export function perfFindings(model: SqlModel): Finding[] {
  const findings: Finding[] = [];
  for (const fk of model.foreignKeys) {
    // A primary key or a unique constraint already has an index, and so does any index that starts with this column.
    if (model.indexed.has(`${fk.table}.${fk.column}`)) continue;
    const symbol = `${fk.table}.${fk.column}`;
    findings.push(
      makeFinding({
        ruleId: "perf.missing_fk_index",
        title: `"${symbol}" has no index, so lookups get slow as data grows`,
        summary: `"${symbol}" points to another table, but nothing helps the database find rows by it. With a few rows nobody notices; with thousands, every page that filters or joins on it slows down, and deleting the parent row can freeze the table.`,
        fixHint: `Add an index: create index on public.${fk.table} (${fk.column});`,
        path: fk.path,
        line: fk.line,
        endLine: fk.endLine,
        symbol,
        quote: quoteOf(model.lines.get(fk.path) ?? new Map(), fk.line, fk.endLine),
        evidenceSummary: `"${symbol}" is a foreign key and no index starts with this column`,
      }),
    );
  }
  return findings;
}
