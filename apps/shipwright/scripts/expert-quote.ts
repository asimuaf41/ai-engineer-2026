// Quotes an Expert request: sets the price and a note for the customer. This is the "you" step of the Expert flow (a person reads the
// request, decides the price, runs this). The customer then sees the amount on their billing page and can press [Pay].
//
//   pnpm --filter shipwright expert:quote <requestId> <usd> "<note>"
//   example: pnpm --filter shipwright expert:quote 0b1c2d3e-... 499 "Fix the profiles table policy and add a test."
//
// Admin tool: it uses the service role, so it can quote any workspace's request. It can quote again (a new price) until the request is paid.
// It never prints the customer's message.
import { parseQuoteArgs } from "../src/lib/billing/expert-quote-core";
import { printSupabaseHost } from "../src/lib/env-host";

printSupabaseHost();

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

async function main(): Promise<void> {
  const parsed = parseQuoteArgs(process.argv.slice(2));
  if (!parsed.ok) fail(parsed.error);
  const { requestId, cents, note } = parsed.value;

  // Loaded only now, so a bad argument above never touches the database.
  const { createAdminClient } = await import("../src/lib/supabase/admin");
  const admin = createAdminClient();

  const found = await admin.from("expert_requests").select("id, org_id, status, quote_cents, paid_at").eq("id", requestId).maybeSingle();
  if (found.error) fail(`Could not read the request (database code ${found.error.code}).`);
  if (!found.data) fail("No Expert request has that id.");
  const request = found.data;
  if (request.paid_at) fail("This request is already paid. Its price can't change.");
  if (request.status !== "new" && request.status !== "quoted") fail(`This request is "${request.status}", so it can't be quoted now (only new or quoted ones).`);

  const quoted = await admin.schema("server").rpc("quote_expert", { p_org_id: request.org_id, p_request_id: request.id, p_cents: cents, p_note: note });
  if (quoted.error) fail(`The database refused the quote (code ${quoted.error.code}).`);

  const before = request.quote_cents === null ? "no price" : `$${(request.quote_cents / 100).toFixed(2)}`;
  console.log(`Quoted request ${request.id}: $${(cents / 100).toFixed(2)} (was ${before}). The customer sees it on their billing page.`);
}

main().catch((error: unknown) => fail(`expert:quote failed: ${error instanceof Error ? error.name : "unknown error"}`));
