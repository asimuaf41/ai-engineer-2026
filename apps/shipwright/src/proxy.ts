import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

// Next.js 16 calls this file "proxy" (it used to be "middleware").
export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  // Everything EXCEPT: static files, optimized images, the favicon, image files, /api/chat (the proxy never touches the chat stream)
  // /api/inngest (the Inngest SDK checks Inngest's own signature, so there is no login to redirect to) and /api/billing/webhook
  // (Stripe checks its own signature inside the route; it has no cookies, and a redirect to /login would make Stripe retry for days).
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/chat|api/inngest|api/billing/webhook(?:/|$)|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
