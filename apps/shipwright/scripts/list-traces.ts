// Lists recent Langfuse traces: names, tags, session, and HOW MANY observations hold an input or an output (never their
// text). Read only. Use it to check the privacy rule: a customer's audit must show "in 0, out 0".
//
//   pnpm --filter shipwright traces            (the last 2 hours)
//   pnpm --filter shipwright traces -- 24      (the last 24 hours)
const publicKey = process.env.LANGFUSE_PUBLIC_KEY;
const secretKey = process.env.LANGFUSE_SECRET_KEY;
const baseUrl = process.env.LANGFUSE_BASE_URL?.replace(/\/$/, "");

// One row of Langfuse's v2 observations API. A trace is all the rows that share a traceId.
type Observation = {
  traceId: string;
  startTime: string;
  traceName?: string | null;
  tags?: string[] | null;
  sessionId?: string | null;
  input?: unknown;
  output?: unknown;
  model?: string | null;
  providedModelName?: string | null;
};
type Page = { data: Observation[]; meta?: { cursor?: string | null } };

async function main(): Promise<void> {
  if (!publicKey || !secretKey || !baseUrl) throw new Error("Set the three LANGFUSE_ settings first.");
  const headers = { Authorization: `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString("base64")}` };
  const hours = Number(process.argv.slice(2).find((arg) => arg !== "--")) || 2;
  const now = Date.now();
  const query = new URLSearchParams({
    fromStartTime: new Date(now - hours * 3_600_000).toISOString(),
    toStartTime: new Date(now + 60_000).toISOString(),
    fields: "core,basic,io,model,trace_context",
    limit: "200",
  });
  const traces = new Map<string, Observation[]>();
  let cursor: string | null | undefined;
  do {
    if (cursor) query.set("cursor", cursor);
    const url = `${baseUrl}/api/public/v2/observations?${query}`;
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`Langfuse answered ${response.status}.`);
    const page = (await response.json()) as Page;
    for (const row of page.data) traces.set(row.traceId, [...(traces.get(row.traceId) ?? []), row]);
    cursor = page.meta?.cursor;
  } while (cursor);

  const filled = (value: unknown) => value !== null && value !== undefined && value !== "";
  const distinct = (values: (string | null | undefined)[]) => [...new Set(values.filter(Boolean))].join(" ");
  const rows = [...traces.values()].map((observations) => ({
    time: observations.map((o) => o.startTime).sort()[0]?.slice(11, 19) ?? "",
    name: distinct(observations.map((o) => o.traceName)) || "(none)",
    tags: distinct(observations.flatMap((o) => o.tags ?? [])),
    session: distinct(observations.map((o) => o.sessionId?.slice(0, 8))),
    obs: observations.length,
    in: observations.filter((o) => filled(o.input)).length,
    out: observations.filter((o) => filled(o.output)).length,
    model: distinct(observations.map((o) => o.model ?? o.providedModelName)),
  }));
  console.table(rows.sort((a, b) => a.time.localeCompare(b.time)));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Could not read the traces.");
  process.exit(1);
});
