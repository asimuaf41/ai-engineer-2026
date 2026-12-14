// Shapes shared by the durable-run code (Day 19). Types only, so server code and client components can both import them.

// What a workflow run is about: an audit (a scan) or a fix. Same words as the `p_kind` of server.set_run_step.
export type RunKind = "scan" | "fix";

// The life of one step, as the database allows it (run_steps_status_check).
// queued -> running -> retrying -> done | failed | skipped | canceled. Final steps never move back.
export type StepStatus = "queued" | "running" | "retrying" | "done" | "failed" | "skipped" | "canceled";

// What a workflow may set. "canceled" is missing on purpose: only a person cancels (cancelScan).
export type StepUpdate = Exclude<StepStatus, "queued" | "canceled">;

// What setRunStep tells the workflow:
//   ok      the step moved
//   ignored the step was already final (a late or repeated message): nothing changed
//   stop    the scan or fix is no longer active: stop now, quietly
export type StepResult = "ok" | "ignored" | "stop";

// One step of the list we show a founder. `step` is a short id like "agent:rls" (the database checks the format);
// `label` is plain English, 1 to 80 characters ("Checking your RLS").
export type StepDef = { step: string; label: string };
