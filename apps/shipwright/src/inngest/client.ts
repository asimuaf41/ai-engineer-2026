// The one Inngest client (Day 19). No `isDev` here on purpose: locally INNGEST_DEV=1 (set by hand in your local env file, never in
// Vercel) sends the SDK to the dev server from `pnpm dev:inngest`; in production the signing keys do the work.
import { Inngest } from "inngest";
import { env } from "@/env";

export const inngest = new Inngest({
  id: "shipwright",
  // Production key (see the env file's schema). Not set locally: the dev server needs none.
  ...(env.INNGEST_EVENT_KEY ? { eventKey: env.INNGEST_EVENT_KEY } : {}),
  // A function may run several steps in one request. The page limit is 300 s, so stop at 240 s and let the next request go on.
  checkpointing: { maxRuntime: "240s" },
});
