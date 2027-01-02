// Starts tracing with the app's settings. Used by the server (instrumentation.ts) and the eval runner.
import { env } from "@/env";
import { startTracing } from "./langfuse";

export function startTracingFromEnv(): boolean {
  const { LANGFUSE_PUBLIC_KEY: publicKey, LANGFUSE_SECRET_KEY: secretKey, LANGFUSE_BASE_URL: baseUrl } = env;
  if (!publicKey || !secretKey || !baseUrl) return false;
  const started = startTracing({ publicKey, secretKey, baseUrl, environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development" });
  if (started) console.log("[tracing] on");
  return started;
}
