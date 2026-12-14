// Fake fixes for the design preview (/design/fix). Nothing here is real.
import type { RunSnapshot, RunStepRow } from "../runs/progress";
import { TEMPLATE_GAVE_UP } from "./plan";
import type { FixPageData } from "./view-model";

const MIGRATION = "supabase/migrations/20261207120000_shipwright_rls_disabled_profiles.sql";

const NEW_FILE_DIFF = `===================================================================
--- /dev/null
+++ b/${MIGRATION}
@@ -0,0 +1,8 @@
+-- Shipwright fix (rls.disabled · profiles): turn on Row Level Security.
+-- Signed-in users can read only their own profile. No update policy on purpose:
+-- profiles has plan and role columns, and a user must never edit those.
+alter table public.profiles enable row level security;
+
+create policy "shipwright: users read own profile" on public.profiles
+  for select to authenticated
+  using ((select auth.uid()) = id);
`;

// Two files, with text that must stay text.
const TWO_FILE_DIFF = `===================================================================
--- a/src/app/api/webhook/route.ts
+++ b/src/app/api/webhook/route.ts
@@ -1,4 +1,5 @@
 export async function POST(request: Request) {
-  const event = await request.json();
+  const body = await request.text();
+  const event = verifySignature(body, request.headers.get("stripe-signature"));
   return handle(event);
 }

===================================================================
--- /dev/null
+++ b/src/lib/banner.ts
@@ -0,0 +1,2 @@
+export const banner = "<script>alert('this stays text')</script>";
+export const veryLongLine = "this line is long on purpose so that the code box has to scroll sideways on a phone while the page itself stays still";
`;

const NOTE = {
  whatWasWrong: 'Anyone who has your app\'s public key could read, change or delete every row in "profiles", because the table has no row-level protection.',
  whatWeChanged: 'We turn the lock on for "profiles" and add one rule: a signed-in person can read only their own profile. Nobody can edit it from the browser.',
  risk: "Medium: screens that show other people's profiles will come back empty.",
  howToTest: ["Run the new migration on a test copy of your database.", "Sign in and open your own profile: it should still work.", "Sign in as someone else and try to see another person's profile: it should be empty."],
  howToUndo: "Revert this pull request, then run the undo SQL in your Supabase SQL editor.",
  setupSteps: ["Run the new migration on a test copy of your database before the real one."],
  undoSql: 'drop policy "shipwright: users read own profile" on public.profiles;\nalter table public.profiles disable row level security;',
};

const REVIEW: FixPageData = {
  slug: "vibe-notes",
  appId: "00000000-0000-4000-8000-000000000001",
  fixId: "00000000-0000-4000-8000-000000000002",
  findingId: "00000000-0000-4000-8000-000000000003",
  title: "Anyone can read and change every profile",
  proof: "proven",
  status: "awaiting_approval",
  method: "template",
  canManage: true,
  canRetry: false,
  retryWithAI: false,
  stopped: false,
  unreadable: false,
  error: null,
  note: NOTE,
  risk: "medium",
  checks: { applies: true, parses: true, ruleRerun: "gone" },
  flags: [],
  diff: NEW_FILE_DIFF,
  prUrl: null,
  patchSha256: "0".repeat(64),
  prCheckedAt: null,
  repoPublic: false,
  progress: null,
};

const PR = "https://github.com/example/vibe-notes/pull/7";
const EMPTY = { note: null, risk: null, checks: null, diff: null } as const;

const step = (id: string, position: number, label: string, status: RunStepRow["status"], detail: string | null = null): RunStepRow => ({ step: id, label, position, status, detail, attempt: status === "queued" ? 0 : 1 });
const MAKING: RunSnapshot = {
  scan: { status: "running", startedAt: "2026-12-13T10:00:00.000Z", finishedAt: null },
  steps: [step("read", 0, "Reading your code", "done"), step("write", 1, "Writing the fix", "running"), step("check", 2, "Checking it", "queued")],
};
const OPENING: RunSnapshot = {
  scan: { status: "running", startedAt: "2026-12-13T10:00:00.000Z", finishedAt: null },
  steps: [
    step("read", 0, "Reading your code", "done"),
    step("write", 1, "Writing the fix", "done"),
    step("check", 2, "Checking it", "done"),
    step("stale_check", 3, "Checking your code didn't change", "done"),
    step("open_pr", 4, "Opening the pull request", "retrying", "Trying again"),
  ],
};

export const FIX_FIXTURES = {
  review: REVIEW,
  member: { ...REVIEW, canManage: false },
  unreadable: { ...REVIEW, unreadable: true, note: null, checks: null },
  "human-check": {
    ...REVIEW,
    title: "The payment webhook does not check who is calling",
    method: "agent",
    proof: "code_only",
    risk: "high",
    checks: { applies: true, parses: true, ruleRerun: "n/a" },
    flags: ['A line with "signature" changed in src/app/api/webhook/route.ts.', "Add STRIPE_WEBHOOK_SECRET to your environment variables."],
    diff: TWO_FILE_DIFF,
    note: { ...NOTE, undoSql: undefined, risk: "High: payments stop being recorded if the secret is missing." },
  },
  generating: { ...REVIEW, ...EMPTY, status: "generating", progress: MAKING },
  "start-failed": { ...REVIEW },
  public: { ...REVIEW, repoPublic: true },
  approved: { ...REVIEW, status: "approved" },
  opening: { ...REVIEW, status: "approved", progress: OPENING },
  "needs-permission": { ...REVIEW, status: "approved" },
  failed: { ...REVIEW, ...EMPTY, status: "failed", error: "We couldn't read your code. Try again.", canRetry: true },
  "ai-gave-up": { ...REVIEW, ...EMPTY, title: "The payment webhook does not check who is calling", method: "agent", proof: "code_only", status: "failed", error: "The AI could not fix this safely: the app has no payment library to check the signature with.", canRetry: true },
  "template-gave-up": { ...REVIEW, ...EMPTY, status: "failed", error: TEMPLATE_GAVE_UP, canRetry: true, retryWithAI: true },
  stale: { ...REVIEW, status: "stale", canRetry: true },
  discarded: { ...REVIEW, status: "discarded" },
  opened: { ...REVIEW, status: "opened", prUrl: PR },
  merged: { ...REVIEW, status: "merged", prUrl: PR },
  closed: { ...REVIEW, status: "closed", prUrl: PR },
} satisfies Record<string, FixPageData>;

export type FixFixtureName = keyof typeof FIX_FIXTURES;
export const FIX_FIXTURE_NAMES = Object.keys(FIX_FIXTURES) as FixFixtureName[];
export const isFixFixtureName = (value: string | undefined): value is FixFixtureName => value !== undefined && Object.hasOwn(FIX_FIXTURES, value);
