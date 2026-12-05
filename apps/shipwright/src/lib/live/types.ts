// The shapes of a live check (Day 17). Pure: types and the two error classes only.

export type LiveMode = "hosted" | "sandbox";

export type SqlRunner = (sql: string, signal?: AbortSignal) => Promise<unknown[]>;

export type ReadyTarget = {
  mode: LiveMode;
  restUrl: string; // .../rest/v1 : only ever called with HEAD
  publicKey: string; // the key every visitor already has; never a secret key
  runReadOnlySql: SqlRunner; // catalog queries only, in a read-only session
  close?: () => Promise<void>;
};

export type LiveTarget = ReadyTarget | { mode: "none"; reason: string };

// anonHasAccess: the public key's role holds at least one privilege on the table (without it, RLS off exposes nothing yet).
export type CatalogTable = { name: string; rlsEnabled: boolean; anonHasAccess: boolean };
// permissive + roles matter: "true" for service_role only, or a restrictive "true", lets nobody extra in.
export type CatalogPolicy = { table: string; name: string; command: string; qual: string | null; withCheck: string | null; permissive: boolean; roles: string[] };
export type CatalogFunction = { schema: string; name: string; securityDefiner: boolean; hasSearchPath: boolean; anonCanExecute: boolean; signedInCanExecute: boolean; isTrigger: boolean };
export type CatalogForeignKey = { table: string; column: string };

// A part is null when its query failed: checks that need it answer "inconclusive", the others still run.
export type Catalog = {
  tables: CatalogTable[] | null;
  policies: CatalogPolicy[] | null;
  functions: CatalogFunction[] | null;
  unindexedFks: CatalogForeignKey[] | null;
};

export type StrangerCount = { httpStatus: number; count: number | null };

// The founder's Supabase access is no longer accepted (401/403 from the Management API): they have to connect again.
export class LiveAuthError extends Error {
  constructor() {
    super("Reconnect Supabase to run live checks");
    this.name = "LiveAuthError";
  }
}

// A run used up its time or its requests.
export class LiveLimitError extends Error {
  constructor(what: "requests" | "time") {
    super(`Live check limit reached (${what})`);
    this.name = "LiveLimitError";
  }
}
