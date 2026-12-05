// Fake catalogs for the live check tests. Used by tests only. (The shapes follow the Vibe Notes demo.)
import type { CheckTarget } from "./checks.ts";
import type { Catalog } from "./types.ts";

export const openCatalog = (): Catalog => ({
  tables: [
    { name: "notes", rlsEnabled: true, anonHasAccess: true },
    { name: "profiles", rlsEnabled: false, anonHasAccess: true },
    { name: "team_settings", rlsEnabled: true, anonHasAccess: true },
  ],
  policies: [
    { table: "notes", name: "anyone can do anything with notes", command: "ALL", qual: "true", withCheck: "true", permissive: true, roles: ["public"] },
    { table: "team_settings", name: "admins manage team settings", command: "ALL", qual: "(((auth.jwt() -> 'user_metadata'::text) ->> 'role'::text) = 'admin'::text)", withCheck: null, permissive: true, roles: ["authenticated"] },
  ],
  functions: [{ schema: "public", name: "make_me_admin", securityDefiner: true, hasSearchPath: false, anonCanExecute: true, signedInCanExecute: true, isTrigger: false }],
  unindexedFks: [
    { table: "notes", column: "author_id" },
    { table: "team_settings", column: "owner_id" },
  ],
});

export const fixedCatalog = (): Catalog => ({
  tables: [
    { name: "notes", rlsEnabled: true, anonHasAccess: true },
    { name: "profiles", rlsEnabled: true, anonHasAccess: true },
    { name: "team_settings", rlsEnabled: true, anonHasAccess: true },
  ],
  policies: [
    { table: "notes", name: "own notes", command: "ALL", qual: "(author_id = ( SELECT auth.uid() AS uid))", withCheck: null, permissive: true, roles: ["public"] },
    { table: "team_settings", name: "admins", command: "ALL", qual: "(owner_id = ( SELECT auth.uid() AS uid))", withCheck: null, permissive: true, roles: ["public"] },
  ],
  functions: [{ schema: "public", name: "make_me_admin", securityDefiner: false, hasSearchPath: true, anonCanExecute: false, signedInCanExecute: false, isTrigger: false }],
  unindexedFks: [],
});

export const brokenCatalog = (): Catalog => ({ tables: null, policies: null, functions: null, unindexedFks: null });

export const stranger = (count: number | null): CheckTarget => ({ isInspected: () => true, countAsStranger: async () => ({ httpStatus: 200, count }) });
export const nobody = (): CheckTarget => ({ isInspected: () => true, countAsStranger: async () => null });

// What the read-only SQL would return for the open catalog, keyed by which query was asked.
export function openRows(sql: string): unknown[] {
  const c = openCatalog();
  if (sql.includes("pg_policies")) return (c.policies ?? []).map((p) => ({ table_name: p.table, policy_name: p.name, command: p.command, qual: p.qual, with_check: p.withCheck, permissive: p.permissive, roles: p.roles.join(",") }));
  if (sql.includes("pg_proc")) return (c.functions ?? []).map((f) => ({ schema_name: f.schema, function_name: f.name, security_definer: f.securityDefiner, has_search_path: f.hasSearchPath, anon_can_execute: f.anonCanExecute, signed_in_can_execute: f.signedInCanExecute, is_trigger: f.isTrigger }));
  if (sql.includes("pg_constraint")) return (c.unindexedFks ?? []).map((k) => ({ table_name: k.table, column_name: k.column }));
  return (c.tables ?? []).map((t) => ({ table_name: t.name, rls_enabled: t.rlsEnabled, anon_has_access: t.anonHasAccess }));
}
