// The step list of one audit (Day 19), written once and used twice: the "Run audit" action gives it to queue_scan (so the database
// has one row per step from the first second), and the workflow uses the same ids to move them. Pure: no I/O.
import { AREAS, type Area } from "./catalog.ts";

export type AuditStepDef = { step: string; label: string };

// What a founder reads on the progress list. Plain English, 1 to 80 characters (the database checks it).
const AGENT_LABEL: Record<Area, string> = {
  security: "Security review",
  rls: "Database access review",
  performance: "Speed review",
  ai_cost: "AI cost review",
  supabase_config: "Supabase settings review",
};

export const agentStepId = (area: Area): string => `agent:${area}`;

export const AUDIT_STEPS: AuditStepDef[] = [
  { step: "claim", label: "Getting ready" },
  { step: "rules", label: "Running 9 quick checks" },
  ...AREAS.map((area) => ({ step: agentStepId(area), label: AGENT_LABEL[area] })),
  { step: "live", label: "Proving findings live" },
  { step: "finish", label: "Scoring your app" },
];
