// Runs once when the server starts (Next.js calls register()). One line says which database this server talks to (the host only,
// never a key), and tracing starts when all three Langfuse settings are there.
import { printSupabaseHost } from "@/lib/env-host";

export async function register(): Promise<void> {
  // Next also loads this for the edge runtime: only the Node server does anything.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    printSupabaseHost();
    if (process.env.LANGFUSE_PUBLIC_KEY && process.env.LANGFUSE_SECRET_KEY && process.env.LANGFUSE_BASE_URL) {
      try {
        const { startTracingFromEnv } = await import("@/lib/observability/start");
        startTracingFromEnv();
      } catch (error) {
        console.warn(`[tracing] could not start: ${error instanceof Error ? error.name : "unknown"}`);
      }
    } else {
      console.log("[tracing] off: set the three LANGFUSE_ settings to turn it on");
    }
  }
}
