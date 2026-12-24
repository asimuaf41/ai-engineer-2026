// Runs once when the server starts (Next.js calls register()). One line: which database this server talks to. The host only, never a key.
import { printSupabaseHost } from "@/lib/env-host";

export function register(): void {
  // Next also loads this for the edge runtime: print once, from the Node server.
  if (process.env.NEXT_RUNTIME === "nodejs") printSupabaseHost();
}
