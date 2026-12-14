// The realtime nudge for fix workflows (Day 19, part 4): "something changed, read the database again". It must never fail a run: the page
// reads the database anyway. (The audit has its own copy in functions/audit.ts.)
import { runChannel } from "@/inngest/channels";
import { inngest } from "@/inngest/client";

export async function nudgeRun(kind: "scan" | "fix", id: string, step: string, status: string): Promise<void> {
  try {
    await inngest.realtime.publish(runChannel({ kind, id }).changed, { step, status });
  } catch (error) {
    console.warn(`[${kind}] nudge failed: ${error instanceof Error ? error.name : "unknown"} id=${id.slice(0, 8)}`);
  }
}
