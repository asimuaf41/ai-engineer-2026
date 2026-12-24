// One-click unsubscribe from the mail app's own "Unsubscribe" button (RFC 8058: POST with List-Unsubscribe=One-Click).
// The signed token in the URL is the proof. A GET is not handled here: the page at /digest/unsubscribe asks first.
import { env } from "@/env";
import { optOutOfDigest } from "@/lib/digest/send";
import { verifyUnsubscribe } from "@/lib/digest/unsubscribe-token";

export async function POST(request: Request): Promise<Response> {
  const token = new URL(request.url).searchParams.get("t");
  const target = env.DIGEST_SECRET ? verifyUnsubscribe(token, env.DIGEST_SECRET) : null;
  if (!target) return Response.json({ error: "bad_link" }, { status: 400 });

  try {
    const ok = await optOutOfDigest(target.orgId, target.userId);
    return ok ? Response.json({ ok: true }) : Response.json({ error: "bad_link" }, { status: 400 });
  } catch (error) {
    console.error(`[digest] one-click unsubscribe failed: ${error instanceof Error ? error.message : "unknown"}`);
    return Response.json({ error: "try_again" }, { status: 502 });
  }
}
