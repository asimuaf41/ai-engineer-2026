// Fake data for the design preview at /design/audit. Nothing here is real, and the real page never imports this file.
import type { RunSnapshot, RunStepRow } from "../runs/progress";
import type { AuditAgentRow, AuditPageData, AuditScanInfo } from "./view";
import type { AuditFindingRow } from "./view-model";

const SLUG = "acme-labs-x7k2";
const APP_ID = "00000000-0000-4000-8000-000000000001";
const SHA = "3f9c2ab81d0e4f6a7b5c8d9e0a1b2c3d4e5f6a7b";

const finished: AuditScanInfo = {
  id: "00000000-0000-4000-8000-0000000000a1",
  status: "succeeded",
  stopped: false,
  canRunAgain: true,
  score: 54,
  error: null,
  commitSha: SHA,
  startedAt: "2026-12-01T09:00:10Z",
  finishedAt: "2026-12-01T09:03:40Z",
  liveStatus: "ran",
  liveMessage: null,
};

// Started 95 s before the server loaded, so the preview shows a believable "time so far".
const running: AuditScanInfo = { ...finished, status: "running", score: null, finishedAt: null, liveStatus: "skipped", startedAt: new Date(Date.now() - 95_000).toISOString() };

const step = (id: string, position: number, label: string, status: RunStepRow["status"], detail: string | null = null, attempt = 0): RunStepRow => ({ step: id, label, position, status, detail, attempt });
// Mid-audit: the first checks are done, two AI reviews are working (one is on its second try), the rest are waiting.
const runningProgress: RunSnapshot = {
  scan: { status: "running", startedAt: running.startedAt, finishedAt: null },
  steps: [
    step("claim", 0, "Getting ready", "done"),
    step("rules", 1, "Running 9 quick checks", "done", "2 problems found"),
    step("agent:security", 2, "Security review", "done"),
    step("agent:rls", 3, "Database access review", "running"),
    step("agent:performance", 4, "Speed review", "retrying", null, 1),
    step("agent:ai_cost", 5, "AI cost review", "queued"),
    step("agent:supabase_config", 6, "Supabase settings review", "queued"),
    step("live", 7, "Proving findings live", "queued"),
    step("finish", 8, "Scoring your app", "queued"),
  ],
};

const checked = (checkId: string, result: "proven" | "not_reproduced" | "inconclusive", summary: string) => ({ checkId, result, summary, checkedAt: "2026-12-01T09:03:30Z" });

const agent = (name: AuditAgentRow["agent"], status: AuditAgentRow["status"], findingsCount = 0, error: string | null = null): AuditAgentRow => ({ agent: name, status, findingsCount, error });
const allDone: AuditAgentRow[] = [agent("security", "succeeded", 3), agent("rls", "succeeded", 2), agent("performance", "succeeded", 1), agent("ai_cost", "succeeded", 1), agent("supabase_config", "succeeded", 1)];

const base: Omit<AuditFindingRow, "id" | "ruleId" | "area" | "severity" | "title" | "summary"> = {
  fixHint: "",
  confidence: "high",
  detector: "rule",
  status: "open",
  filePath: null,
  line: null,
  endLine: null,
  quote: null,
  liveChecks: [],
  canRecheck: false,
};

export const FINDINGS: AuditFindingRow[] = [
  {
    ...base,
    id: "f1",
    ruleId: "rls.disabled",
    area: "rls",
    severity: "critical",
    title: "Anyone can read every note",
    status: "proven",
    canRecheck: true,
    liveChecks: [checked("rls_off", "proven", "A stranger with your public key can count 4 rows of notes.")],
    summary: "The notes table has no row level security, so anyone who has your public key can read or change every user's notes.",
    fixHint: "Turn on row level security for the notes table and add a policy that only lets the owner of a row read it.",
    filePath: "supabase/migrations/20260101_notes.sql",
    line: 4,
    endLine: 9,
    quote: "create table public.notes (\n  id uuid primary key,\n  user_id uuid not null,\n  body text not null\n);",
  },
  {
    ...base,
    id: "f2",
    ruleId: "webhook.no_signature",
    area: "security",
    severity: "critical",
    title: "Stripe webhook does not check who sent it",
    summary: "Anyone can call this address and pretend a payment happened, which would upgrade their account for free.",
    fixHint: "Verify the signature with stripe.webhooks.constructEvent and the raw request body before acting on the event.",
    detector: "agent",
    confidence: "high",
    filePath: "src/app/api/stripe/webhook/route.ts",
    line: 7,
    endLine: 9,
    quote: "const event = await req.json();\nif (event.type === \"checkout.session.completed\") {\n  await admin.from(\"profiles\").update({ plan: \"pro\" });",
  },
  {
    ...base,
    id: "f3",
    ruleId: "auth.idor",
    area: "security",
    severity: "high",
    title: "Signed-in users can open other people's invoices",
    canRecheck: true,
    liveChecks: [checked("anon_execute", "inconclusive", "This finding isn't about a database function we can find, so a live check can't settle it.")],
    summary: "The invoice route trusts the id in the address and never checks that the invoice belongs to the person asking.",
    fixHint: "Add .eq('user_id', user.id) to the query, or rely on a row level security policy.",
    detector: "agent",
    confidence: "medium",
    filePath: "src/app/api/invoices/route.ts",
    line: 14,
    endLine: 14,
    quote: "const { data } = await db.from(\"invoices\").select(\"*\").eq(\"id\", id).single();",
  },
  {
    ...base,
    id: "f4",
    ruleId: "ai.no_rate_limit",
    area: "ai_cost",
    severity: "high",
    title: "Anyone can run up your AI bill",
    summary: "The summarize route calls a paid model for any visitor, with no sign-in and no limit per person.",
    fixHint: "Require sign-in and add a per-user rate limit.",
    detector: "agent",
    confidence: "low",
    filePath: "src/app/api/summarize/route.ts",
    line: 3,
    endLine: 12,
    quote: "export async function POST(req: Request) {\n  const { text } = await req.json();\n  const result = await generateText({ model, prompt: text });\n  // <script>alert('this stays plain text')</script>\n  return Response.json(result);\n}\n// line 7\n// line 8",
  },
  {
    ...base,
    id: "f5",
    ruleId: "perf.missing_fk_index",
    area: "performance",
    severity: "medium",
    title: "Looking up notes by user will get slow",
    canRecheck: true,
    liveChecks: [checked("fk_index", "not_reproduced", "notes.user_id is not an unindexed foreign key in your live database.")],
    summary: "notes.user_id has no index, so every lookup by user scans the whole table as it grows.",
    fixHint: "Create an index on notes (user_id).",
    filePath: "supabase/migrations/20260101_notes.sql",
    line: 5,
    endLine: 5,
    quote: "  user_id uuid not null,",
  },
  {
    ...base,
    id: "f6",
    ruleId: "ai.no_max_tokens",
    area: "ai_cost",
    severity: "low",
    title: "An AI answer has no length limit",
    summary: "One very long answer could cost much more than expected.",
    fixHint: "Set maxOutputTokens on the call.",
    filePath: "src/app/api/summarize/route.ts",
    line: 5,
    endLine: 5,
    quote: "const result = await generateText({ model, prompt: text });",
  },
  {
    ...base,
    id: "f7",
    ruleId: "rls.disabled",
    area: "rls",
    severity: "critical",
    title: "Anyone can read the invoices table",
    summary: "This table is in your live database but not in your code, and it has no row level security.",
    detector: "live",
    status: "proven",
    canRecheck: true,
    liveChecks: [checked("rls_off", "proven", "A stranger with your public key can count 1 row of invoices.")],
  },
];

const dismissedTwo: AuditFindingRow[] = [
  { ...FINDINGS[4]!, status: "dismissed" },
  { ...FINDINGS[5]!, status: "dismissed" },
];

const many: AuditFindingRow[] = Array.from({ length: 4 }, (_, copy) => FINDINGS.map((finding) => ({ ...finding, id: `${finding.id}-${copy}`, filePath: finding.filePath ? finding.filePath.replace(/(\.\w+)$/, `-${copy}$1`) : null }))).flat();

const page = (over: Partial<AuditPageData>): AuditPageData => ({
  slug: SLUG,
  appId: APP_ID,
  repoFullName: "acme-labs/notes-app",
  canManage: true,
  hasReadyIndex: true,
  liveEnabled: true,
  scan: finished,
  agents: allDone,
  findings: FINDINGS,
  findingsTruncated: false,
  progress: null,
  ...over,
});

export const AUDIT_FIXTURES = {
  finished: page({}),
  running: page({ scan: running, progress: runningProgress, agents: [agent("security", "succeeded", 3), agent("rls", "running"), agent("performance", "running"), agent("ai_cost", "queued"), agent("supabase_config", "queued")], findings: FINDINGS.filter((f) => f.detector === "rule") }),
  queued: page({ scan: { ...running, startedAt: null }, agents: [], findings: [], progress: { scan: { status: "queued", startedAt: null, finishedAt: null }, steps: runningProgress.steps.map((item) => ({ ...item, status: "queued" as const, detail: null, attempt: 0 })) } }),
  canceled: page({ scan: { ...finished, status: "canceled", score: null, error: "Stopped by a team member." }, agents: [agent("security", "succeeded", 3), agent("rls", "skipped"), agent("performance", "skipped"), agent("ai_cost", "skipped"), agent("supabase_config", "skipped")], findings: FINDINGS.filter((f) => f.detector === "rule") }),
  "agent-failed": page({ agents: [agent("security", "succeeded", 3), agent("rls", "failed", 0, "The database access check couldn't finish. Try again in a few minutes."), agent("performance", "succeeded", 1), agent("ai_cost", "succeeded", 1), agent("supabase_config", "succeeded", 1)] }),
  "agent-skipped": page({ agents: [agent("security", "skipped", 0, "AI review isn't switched on yet, so only the rule checks ran."), agent("rls", "skipped", 0, "AI review isn't switched on yet, so only the rule checks ran."), agent("performance", "skipped", 0, "AI review isn't switched on yet, so only the rule checks ran."), agent("ai_cost", "skipped", 0, "AI review isn't switched on yet, so only the rule checks ran."), agent("supabase_config", "skipped", 0, "AI review isn't switched on yet, so only the rule checks ran.")], findings: FINDINGS.filter((f) => f.detector === "rule") }),
  "low-confidence": page({ findings: [FINDINGS[3]!, FINDINGS[2]!] }),
  dismissed: page({ findings: [...FINDINGS.slice(0, 4), ...dismissedTwo] }),
  many: page({ findings: many }),
  "no-findings": page({ scan: { ...finished, score: 100 }, findings: [] }),
  "scan-failed": page({ scan: { ...finished, status: "failed", score: null, error: "We couldn't read your code index. Please run the audit again." }, agents: [], findings: [] }),
  stopped: page({ scan: { ...running, stopped: true, canRunAgain: false }, agents: [agent("security", "succeeded", 3), agent("rls", "running"), agent("performance", "queued"), agent("ai_cost", "queued"), agent("supabase_config", "queued")], findings: FINDINGS.filter((f) => f.detector === "rule") }),
  empty: page({ scan: null, agents: [], findings: [] }),
  "no-index": page({ scan: null, agents: [], findings: [], hasReadyIndex: false }),
  "live-off": page({ liveEnabled: false, scan: { ...finished, liveStatus: "skipped" } }),
  "live-failed": page({ scan: { ...finished, liveStatus: "failed", liveMessage: "Reconnect Supabase to run live checks" } }),
  member: page({ canManage: false }),
  "member-empty": page({ canManage: false, scan: null, agents: [], findings: [] }),
} satisfies Record<string, AuditPageData>;

export type AuditFixtureName = keyof typeof AUDIT_FIXTURES;
export const AUDIT_FIXTURE_NAMES = Object.keys(AUDIT_FIXTURES) as AuditFixtureName[];
export const isAuditFixtureName = (value: unknown): value is AuditFixtureName => typeof value === "string" && Object.hasOwn(AUDIT_FIXTURES, value);
