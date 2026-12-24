// Stripe calls this when money moves. The signature is the only proof it is Stripe, so it is checked on the RAW text first
// (reading JSON first would change the bytes and break the check). All the logic is in src/lib/billing/webhook-core.ts.
// proxy.ts skips this route: there is no login, and a redirect would make Stripe retry for days.
import { handleWebhook } from "@/lib/billing/webhook";

export const runtime = "nodejs";
// Stripe waits about this long; a slow answer is retried. No AI calls and no emails in here.
export const maxDuration = 10;

export async function POST(request: Request): Promise<Response> {
  const body = await request.text();
  const result = await handleWebhook({ body, signature: request.headers.get("stripe-signature") });
  return Response.json(result.body, { status: result.status });
}
