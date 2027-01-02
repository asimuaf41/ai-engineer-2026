import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
  server: {
    // "demo" plays scripted replies with no key; "live" calls Claude through @repo/ai.
    SHIPWRIGHT_AI_MODE: z.enum(["demo", "live"]).default("demo"),
    ANTHROPIC_API_KEY: z
      .string()
      .startsWith("sk-ant-", 'ANTHROPIC_API_KEY must start with "sk-ant-".')
      .optional(),
    // Signs tool approvals so a modified browser can't fake an "Approve" click.
    // Generate one with: openssl rand -base64 32
    TOOL_APPROVAL_SECRET: z.string().min(32, "TOOL_APPROVAL_SECRET should be at least 32 characters"),
    // Daily free-question quota. Upstash Redis keeps exact counts across servers; without it we fall back
    // to memory (fine for local dev, loose on Vercel).
    UPSTASH_REDIS_REST_URL: z.url().optional(),
    UPSTASH_REDIS_REST_TOKEN: z.string().min(1).optional(),
    // Mixed into the hash of each visitor's IP, so raw IPs are never stored. Generate: openssl rand -base64 32
    QUOTA_SALT: z.string().min(16, "QUOTA_SALT should be at least 16 characters").optional(),
    // Free questions per person per day, and live answers for everyone per day. Past the global number,
    // everyone gets the scripted demo answer instead of a real one.
    DEMO_DAILY_LIMIT: z.coerce.number().int().positive().default(5),
    DEMO_GLOBAL_DAILY_LIMIT: z.coerce.number().int().positive().default(300),
    // Voyage AI key for code embeddings (src/lib/ai/embeddings.ts). Optional so builds pass without it;
    // call isEmbeddingConfigured() before embedding. Server only.
    VOYAGE_API_KEY: z.string().min(1).optional(),
    // How fast we may talk to Voyage. The defaults suit an account without a payment method; raise them after adding one.
    EMBEDDING_MAX_TOKENS_PER_MINUTE: z.coerce.number().int().positive().default(8000),
    EMBEDDING_MAX_REQUESTS_PER_MINUTE: z.coerce.number().int().positive().default(3),
    // Development only: index just the first N chunks (0 = all). Ignored in production. See code-index/index-plan.ts.
    DEV_INDEX_MAX_CHUNKS: z.coerce.number().int().min(0).default(0),
    // Which Claude model the audit agents use: haiku (default, cheap, for building and testing), sonnet or opus. Day 22 picks one with evals.
    SHIPWRIGHT_AUDIT_MODEL: z.enum(["haiku", "sonnet", "opus"]).optional(),
    // Day 22 tracing (Langfuse). All three, or tracing is off. Plain optional strings: a typo must never stop the app.
    LANGFUSE_PUBLIC_KEY: z.string().min(1).optional(),
    LANGFUSE_SECRET_KEY: z.string().min(1).optional(),
    LANGFUSE_BASE_URL: z.string().min(1).optional(),
    // Which Claude model writes AI fixes (Day 18). Its own setting, so fixes can use a stronger model than audits. Default haiku.
    SHIPWRIGHT_FIX_MODEL: z.enum(["haiku", "sonnet", "opus"]).optional(),
    // Day 17 sandbox (development only; ignored in production). A local copy of Vibe Notes with fake data, for the live checks.
    SHIPWRIGHT_SANDBOX_APP_ID: z.uuid().optional(),
    SHIPWRIGHT_SANDBOX_SUPABASE_URL: z.url().optional(),
    SHIPWRIGHT_SANDBOX_DB_URL: z.string().startsWith("postgres").optional(),
    SHIPWRIGHT_SANDBOX_SITE_URL: z.url().optional(),
    // Day 19: "1" makes the Inngest SDK talk to the local dev server (pnpm dev:inngest). Local only, never set it in Vercel.
    INNGEST_DEV: z.string().optional(),
    // Day 19, production: the keys that let this app send events to Inngest and check that a call really came from Inngest.
    // Set both in Vercel (Inngest dashboard > Manage > Event keys / Signing key). Never together with INNGEST_DEV.
    INNGEST_EVENT_KEY: z.string().min(1).optional(),
    INNGEST_SIGNING_KEY: z.string().min(1).optional(),
    // Set by Vercel (the production domain without "https://"). lib/site.ts uses it when NEXT_PUBLIC_APP_URL is unset.
    VERCEL_PROJECT_PRODUCTION_URL: z.string().optional(),
    // Weekly digest (Day 20 level-up). Resend's API key; without it the digest runs in log-only mode (counts only, no email sent).
    RESEND_API_KEY: z.string().startsWith("re_", 'RESEND_API_KEY must start with "re_".').optional(),
    // Both are also used by the "payment failed" emails (Day 21), which need both in production.
    // Who the digest comes from, e.g. "Shipwright <digest@yourdomain.com>" (a domain verified in Resend). Default: Resend's test sender.
    DIGEST_FROM: z.string().min(3).optional(),
    // Signs the one-click unsubscribe links. Without it no digest is sent (a link we can't verify is a link we can't honour).
    // Generate one with: openssl rand -base64 32
    DIGEST_SECRET: z.string().min(32, "DIGEST_SECRET should be at least 32 characters").optional(),
    // Day 21 billing. Stripe's secret key (sk_test_... while testing). Required: payments must not half-work. Only src/lib/billing/stripe.ts reads it.
    // Builds and checks without a real key use SKIP_ENV_VALIDATION=1.
    STRIPE_SECRET_KEY: z.string().startsWith("sk_", 'STRIPE_SECRET_KEY must start with "sk_".'),
    // Signs every webhook call from Stripe, so we can tell a real one from a forged one. Required. Locally: `stripe listen --print-secret`
    // (the Dashboard endpoint has a different secret; each place has its own).
    STRIPE_WEBHOOK_SECRET: z.string().startsWith("whsec_", 'STRIPE_WEBHOOK_SECRET must start with "whsec_".'),
  },
  client: {
    // Optional: lib/site.ts falls back to the Vercel domain, then to localhost.
    NEXT_PUBLIC_APP_URL: z.url().optional(),
  },
  runtimeEnv: {
    SHIPWRIGHT_AI_MODE: process.env.SHIPWRIGHT_AI_MODE,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    TOOL_APPROVAL_SECRET: process.env.TOOL_APPROVAL_SECRET,
    UPSTASH_REDIS_REST_URL: process.env.UPSTASH_REDIS_REST_URL,
    UPSTASH_REDIS_REST_TOKEN: process.env.UPSTASH_REDIS_REST_TOKEN,
    QUOTA_SALT: process.env.QUOTA_SALT,
    DEMO_DAILY_LIMIT: process.env.DEMO_DAILY_LIMIT,
    DEMO_GLOBAL_DAILY_LIMIT: process.env.DEMO_GLOBAL_DAILY_LIMIT,
    VOYAGE_API_KEY: process.env.VOYAGE_API_KEY,
    EMBEDDING_MAX_TOKENS_PER_MINUTE: process.env.EMBEDDING_MAX_TOKENS_PER_MINUTE,
    EMBEDDING_MAX_REQUESTS_PER_MINUTE: process.env.EMBEDDING_MAX_REQUESTS_PER_MINUTE,
    DEV_INDEX_MAX_CHUNKS: process.env.DEV_INDEX_MAX_CHUNKS,
    SHIPWRIGHT_AUDIT_MODEL: process.env.SHIPWRIGHT_AUDIT_MODEL,
    LANGFUSE_PUBLIC_KEY: process.env.LANGFUSE_PUBLIC_KEY,
    LANGFUSE_SECRET_KEY: process.env.LANGFUSE_SECRET_KEY,
    LANGFUSE_BASE_URL: process.env.LANGFUSE_BASE_URL,
    SHIPWRIGHT_FIX_MODEL: process.env.SHIPWRIGHT_FIX_MODEL,
    SHIPWRIGHT_SANDBOX_APP_ID: process.env.SHIPWRIGHT_SANDBOX_APP_ID,
    SHIPWRIGHT_SANDBOX_SUPABASE_URL: process.env.SHIPWRIGHT_SANDBOX_SUPABASE_URL,
    SHIPWRIGHT_SANDBOX_DB_URL: process.env.SHIPWRIGHT_SANDBOX_DB_URL,
    SHIPWRIGHT_SANDBOX_SITE_URL: process.env.SHIPWRIGHT_SANDBOX_SITE_URL,
    INNGEST_DEV: process.env.INNGEST_DEV,
    INNGEST_EVENT_KEY: process.env.INNGEST_EVENT_KEY,
    INNGEST_SIGNING_KEY: process.env.INNGEST_SIGNING_KEY,
    VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    DIGEST_FROM: process.env.DIGEST_FROM,
    DIGEST_SECRET: process.env.DIGEST_SECRET,
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  },
  emptyStringAsUndefined: true,
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
});

// True when the audit agents can call Claude (a key is set). The key stays optional so builds pass without it. Server code only.
export const isAuditAIConfigured = (): boolean => Boolean(env.ANTHROPIC_API_KEY);

// Production builds and deployments. The sandbox settings above are ignored when this is true.
export const isProduction = (): boolean => process.env.NODE_ENV === "production";

// True when a Voyage key is set. Server code only (it reads a server variable).
export const isEmbeddingConfigured = (): boolean => Boolean(env.VOYAGE_API_KEY);
