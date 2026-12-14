// Realtime (Day 19): one channel per run, one topic. It is a NUDGE ("something changed, read the database again"), never the data:
// the database (run_steps) stays the source of truth, so a missed message costs nothing.
import { realtime, staticSchema } from "inngest/realtime";

export const runChannel = realtime.channel({
  name: ({ kind, id }: { kind: "scan" | "fix"; id: string }) => `run:${kind}:${id}`,
  topics: { changed: { schema: staticSchema<{ step: string; status: string }>() } },
});
