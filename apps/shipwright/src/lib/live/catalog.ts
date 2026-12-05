// Reads the founder's database catalog through the read-only SQL of the target (Day 17). Every row is checked with Zod.
import { z } from "zod";
import type { Budget } from "./limits.ts";
import { FUNCTIONS_SQL, MAX_ROWS, POLICIES_SQL, TABLES_SQL, UNINDEXED_FKS_SQL } from "./queries.ts";
import { LiveAuthError, type Catalog, type ReadyTarget } from "./types.ts";

const Table = z.object({ table_name: z.string(), rls_enabled: z.boolean(), anon_has_access: z.boolean() });
const Policy = z.object({ table_name: z.string(), policy_name: z.string(), command: z.string(), qual: z.string().nullable(), with_check: z.string().nullable(), permissive: z.boolean(), roles: z.string() });
const Fn = z.object({ schema_name: z.string(), function_name: z.string(), security_definer: z.boolean(), has_search_path: z.boolean(), anon_can_execute: z.boolean(), signed_in_can_execute: z.boolean(), is_trigger: z.boolean() });
const Fk = z.object({ table_name: z.string(), column_name: z.string() });

export async function readCatalog(target: Pick<ReadyTarget, "runReadOnlySql">, budget: Budget): Promise<Catalog> {
  // One query failing leaves the others usable. A refused login is different: it ends the whole run.
  async function part<Row, Out>(sql: string, schema: z.ZodType<Row>, map: (row: Row) => Out, name: string): Promise<Out[] | null> {
    try {
      const rows = await target.runReadOnlySql(sql, budget.take());
      if (rows.length > MAX_ROWS) return null; // cut short: "missing" could be wrong, so this part is unknown
      return z.array(schema).parse(rows).map(map);
    } catch (error) {
      if (error instanceof LiveAuthError) throw error;
      // The name and a code only: never the message (it can quote the database).
      console.warn(`[live] catalog ${name} failed: ${error instanceof Error ? error.name : "unknown"}`);
      return null;
    }
  }

  const tables = await part(TABLES_SQL, Table, (r) => ({ name: r.table_name, rlsEnabled: r.rls_enabled, anonHasAccess: r.anon_has_access }), "tables");
  const policies = await part(POLICIES_SQL, Policy, (r) => ({ table: r.table_name, name: r.policy_name, command: r.command, qual: r.qual, withCheck: r.with_check, permissive: r.permissive, roles: r.roles.split(",").filter(Boolean) }), "policies");
  const functions = await part(FUNCTIONS_SQL, Fn, (r) => ({ schema: r.schema_name, name: r.function_name, securityDefiner: r.security_definer, hasSearchPath: r.has_search_path, anonCanExecute: r.anon_can_execute, signedInCanExecute: r.signed_in_can_execute, isTrigger: r.is_trigger }), "functions");
  const unindexedFks = await part(UNINDEXED_FKS_SQL, Fk, (r) => ({ table: r.table_name, column: r.column_name }), "foreign keys");
  return { tables, policies, functions, unindexedFks };
}
