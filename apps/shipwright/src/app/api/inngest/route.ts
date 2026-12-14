// Inngest calls this endpoint to run workflow steps. The SDK checks Inngest's signature itself (in production), which is why
// proxy.ts leaves /api/inngest alone: there is no person to redirect to a login page.
import { serve } from "inngest/next";
import { env } from "@/env";
import { inngest } from "@/inngest/client";
import { functions } from "@/inngest/functions";

// A step may run for up to 300 s, the most a function may run. The client stops a request at 240 s (checkpointing) and goes on in the next one.
export const maxDuration = 300;

export const { GET, POST, PUT } = serve({ client: inngest, functions, ...(env.INNGEST_SIGNING_KEY ? { signingKey: env.INNGEST_SIGNING_KEY } : {}) });
