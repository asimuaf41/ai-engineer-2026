// Read-only SQL on a hosted project, through Supabase's Management API (Day 17). The ONLY POST of the live checks: it goes to
// .../database/query/read-only, which runs as supabase_read_only_user. Errors carry a status number, never a body.
import { REQUEST_TIMEOUT_MS } from "./limits.ts";
import { LiveAuthError } from "./types.ts";

const API = "https://api.supabase.com";

export async function runHostedReadOnlySql(input: { ref: string; accessToken: string; sql: string; signal?: AbortSignal | undefined; send?: typeof fetch }): Promise<unknown[]> {
  if (!/^[a-z]{20}$/.test(input.ref)) throw new Error("Not a Supabase project reference.");
  const send = input.send ?? fetch;
  const response = await send(`${API}/v1/projects/${input.ref}/database/query/read-only`, {
    method: "POST",
    headers: { authorization: `Bearer ${input.accessToken}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ query: input.sql }),
    cache: "no-store",
    redirect: "error",
    signal: input.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 401 || response.status === 403) throw new LiveAuthError();
  if (!response.ok) throw Object.assign(new Error(`Read-only query failed with status ${response.status}`), { name: "LiveSqlError", status: response.status });
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw Object.assign(new Error("Unexpected answer from the read-only query"), { name: "LiveSqlError" });
  return rows;
}
