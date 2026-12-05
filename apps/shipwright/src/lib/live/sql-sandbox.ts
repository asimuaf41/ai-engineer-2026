// Read-only SQL on the local sandbox database (Day 17). Every query runs inside "begin read only". Development only.
import "server-only";
import postgres from "postgres";
import { REQUEST_TIMEOUT_MS } from "./limits.ts";
import type { SqlRunner } from "./types.ts";

export function sandboxSql(dbUrl: string): { run: SqlRunner; close(): Promise<void> } {
  const sql = postgres(dbUrl, {
    max: 1,
    connect_timeout: REQUEST_TIMEOUT_MS / 1000,
    idle_timeout: 5,
    connection: { statement_timeout: REQUEST_TIMEOUT_MS },
    onnotice: () => {},
  });
  return {
    run: async (query) => {
      const rows = await sql.begin("read only", (transaction) => transaction.unsafe(query));
      return Array.from(rows as unknown as Iterable<unknown>);
    },
    close: () => sql.end({ timeout: 2 }),
  };
}
