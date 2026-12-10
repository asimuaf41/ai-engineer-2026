import assert from "node:assert/strict";
import { TEMPLATE_GAVE_UP } from "../fix/plan.ts";
import { test } from "node:test";
import {
  fixControl,
  announceFinished,
  canChangeStatus,
  clampQuote,
  findingLink,
  groupBySeverity,
  needsLiveCheck,
  originLabel,
  liveHeader,
  proofState,
  placeLabel,
  quoteFromEvidence,
  runButtonState,
  stripInvisible,
  severityCounts,
  splitDismissed,
  statusesBefore,
  validateExpertMessage,
  type AuditFindingRow,
} from "./view-model.ts";

const SHA = "3f9c2ab81d0e4f6a7b5c8d9e0a1b2c3d4e5f6a7b";
const row = (over: Partial<AuditFindingRow> = {}): AuditFindingRow => ({
  id: "a",
  ruleId: "auth.idor",
  area: "security",
  severity: "high",
  title: "t",
  summary: "s",
  fixHint: "",
  liveChecks: [],
  canRecheck: false,
  confidence: "high",
  detector: "agent",
  status: "open",
  filePath: "src/a.ts",
  line: 3,
  endLine: 3,
  quote: null,
  ...over,
});

test("groups: critical first, low last, empty groups left out, stable inside", () => {
  const groups = groupBySeverity([row({ id: "1", severity: "low" }), row({ id: "2", severity: "critical", filePath: "z.ts" }), row({ id: "3", severity: "critical", filePath: "b.ts" })]);
  assert.deepEqual(groups.map((g) => g.severity), ["critical", "low"]);
  assert.deepEqual(groups[0]?.findings.map((f) => f.id), ["3", "2"]);
  assert.deepEqual(groupBySeverity([]), []);
});

test("counts: one number per severity, zero when none", () => {
  assert.deepEqual(severityCounts([row({ severity: "high" }), row({ severity: "high" }), row({ severity: "low" })]), { critical: 0, high: 2, medium: 0, low: 1 });
});

test("dismissed findings go to their own list", () => {
  const { active, dismissed } = splitDismissed([row({ id: "1" }), row({ id: "2", status: "dismissed" }), row({ id: "3", status: "proven" })]);
  assert.deepEqual(active.map((f) => f.id), ["1", "3"]);
  assert.deepEqual(dismissed.map((f) => f.id), ["2"]);
});

test("origin: 'Rule' or 'AI · <confidence> confidence'", () => {
  assert.equal(originLabel("rule", "high"), "Rule");
  assert.equal(originLabel("agent", "medium"), "AI · medium confidence");
});

test("live check: only an AI finding with low confidence", () => {
  assert.equal(needsLiveCheck({ detector: "agent", confidence: "low" }), true);
  assert.equal(needsLiveCheck({ detector: "agent", confidence: "medium" }), false);
  assert.equal(needsLiveCheck({ detector: "rule", confidence: "low" }), false);
});

test("quote: at most 6 lines, and it says when it cut", () => {
  const text = Array.from({ length: 9 }, (_, i) => `line ${i + 1}`).join("\n");
  const result = clampQuote(text);
  assert.equal(result.text.split("\n").length, 6);
  assert.equal(result.truncated, true);
  assert.deepEqual(clampQuote("a\nb"), { text: "a\nb", truncated: false });
});

test("quote: trailing blank lines and Windows line breaks are tidied", () => {
  assert.deepEqual(clampQuote("a\r\nb\r\n\r\n\r\n"), { text: "a\nb", truncated: false });
});

test("quote: control characters and terminal escapes are removed, tabs kept", () => {
  assert.equal(clampQuote("a\u001b[31mred\u0007\tb\u0000").text, "a[31mred\tb");
});

test("quote: a very long line is cut", () => {
  const result = clampQuote("x".repeat(500));
  assert.ok(result.text.length <= 201);
  assert.equal(result.truncated, true);
});

test("quote: markup stays text (nothing is interpreted here, the page prints it as plain text)", () => {
  assert.equal(clampQuote('<b onclick="alert(1)">x</b>').text, '<b onclick="alert(1)">x</b>');
});

test("evidence: only a non-empty string quote is believed", () => {
  assert.equal(quoteFromEvidence({ quote: "const a = 1;" }), "const a = 1;");
  for (const bad of [null, undefined, 5, "x", [], {}, { quote: 5 }, { quote: "  " }, { quote: { a: 1 } }]) assert.equal(quoteFromEvidence(bad), null);
});

test("link: the GitHub address of the scanned commit and lines", () => {
  assert.equal(findingLink("acme/app", SHA, { filePath: "src/a b.ts", line: 3, endLine: 5 }), `https://github.com/acme/app/blob/${SHA}/src/a%20b.ts#L3-L5`);
  assert.equal(findingLink("acme/app", SHA, { filePath: "src/a.ts", line: 3, endLine: null }), `https://github.com/acme/app/blob/${SHA}/src/a.ts#L3`);
  assert.equal(findingLink("acme/app", SHA, { filePath: "src/a.ts", line: 9, endLine: 4 }), `https://github.com/acme/app/blob/${SHA}/src/a.ts#L9`);
});

test("link: none when the commit, file or line is missing or not safe", () => {
  assert.equal(findingLink("acme/app", null, { filePath: "a.ts", line: 1, endLine: 1 }), null);
  assert.equal(findingLink("acme/app", SHA, { filePath: null, line: 1, endLine: 1 }), null);
  assert.equal(findingLink("acme/app", SHA, { filePath: "a.ts", line: null, endLine: null }), null);
  assert.equal(findingLink("acme/app", SHA, { filePath: "../etc/passwd", line: 1, endLine: 1 }), null);
  assert.equal(findingLink("evil.com/x?y", SHA, { filePath: "a.ts", line: 1, endLine: 1 }), null);
  assert.equal(findingLink("acme/app", "main", { filePath: "a.ts", line: 1, endLine: 1 }), null);
});

test("place: path and line as text", () => {
  assert.equal(placeLabel({ filePath: "src/a.ts", line: 7 }), "src/a.ts:7");
  assert.equal(placeLabel({ filePath: "src/a.ts", line: null }), "src/a.ts");
  assert.equal(placeLabel({ filePath: null, line: 7 }), null);
});

test("announce: nothing on the first look, then one sentence per agent that just finished", () => {
  const agents = [
    { agent: "security" as const, status: "succeeded" as const, findingsCount: 3 },
    { agent: "rls" as const, status: "running" as const, findingsCount: 0 },
  ];
  assert.equal(announceFinished(null, agents), "");
  assert.equal(announceFinished({ security: "running", rls: "running" }, agents), "Security check finished: 3 findings");
  assert.equal(announceFinished({ security: "succeeded", rls: "running" }, agents), "");
});

test("announce: one finding, a failure and a skip are worded", () => {
  const next = [
    { agent: "security" as const, status: "succeeded" as const, findingsCount: 1 },
    { agent: "performance" as const, status: "failed" as const, findingsCount: 0 },
    { agent: "ai_cost" as const, status: "skipped" as const, findingsCount: 0 },
  ];
  assert.equal(
    announceFinished({ security: "queued", performance: "running", ai_cost: "queued" }, next),
    "Security check finished: 1 finding. Performance check couldn't finish. AI costs check skipped",
  );
});

test("run button: members never see it, no index disables it, running says so", () => {
  const done = { status: "succeeded", stopped: false, canRunAgain: true };
  assert.equal(runButtonState({ canManage: false, hasReadyIndex: true, scan: done }), "hidden");
  assert.equal(runButtonState({ canManage: true, hasReadyIndex: false, scan: null }), "no_index");
  assert.equal(runButtonState({ canManage: true, hasReadyIndex: true, scan: null }), "ready");
  assert.equal(runButtonState({ canManage: true, hasReadyIndex: true, scan: done }), "ready");
  assert.equal(runButtonState({ canManage: true, hasReadyIndex: true, scan: { status: "running", stopped: false, canRunAgain: false } }), "running");
  assert.equal(runButtonState({ canManage: true, hasReadyIndex: true, scan: { status: "failed", stopped: false, canRunAgain: true } }), "ready");
});

test("run button: a cut-off audit waits for the database's 30 minutes", () => {
  assert.equal(runButtonState({ canManage: true, hasReadyIndex: true, scan: { status: "running", stopped: true, canRunAgain: false } }), "cooldown");
  assert.equal(runButtonState({ canManage: true, hasReadyIndex: true, scan: { status: "running", stopped: true, canRunAgain: true } }), "ready");
});

test("status: dismiss from open, proven or fixing; reopen only from dismissed; fixed is never touched", () => {
  for (const from of ["open", "proven", "fixing"]) assert.equal(canChangeStatus(from, "dismissed"), true, from);
  assert.equal(canChangeStatus("dismissed", "dismissed"), false);
  assert.equal(canChangeStatus("fixed", "dismissed"), false);
  assert.equal(canChangeStatus("dismissed", "open"), true);
  for (const from of ["open", "fixed", "proven", "fixing", "nonsense"]) assert.equal(canChangeStatus(from, "open"), false, from);
  assert.deepEqual(statusesBefore("open"), ["dismissed"]);
});

test("invisible characters that change how code looks are removed (Trojan Source)", () => {
  assert.equal(stripInvisible("a\u202eb\u200bc\u2066d\ufeff"), "abcd");
  assert.equal(clampQuote("if (admin\u202e) {").text, "if (admin) {");
  assert.equal(stripInvisible("plain text, ünïcödé stays"), "plain text, ünïcödé stays");
});

test("run button: an audit that is going wins over 'no index'; queued and cut off follows the same split", () => {
  assert.equal(runButtonState({ canManage: true, hasReadyIndex: false, scan: { status: "running", stopped: false, canRunAgain: false } }), "running");
  assert.equal(runButtonState({ canManage: true, hasReadyIndex: false, scan: { status: "succeeded", stopped: false, canRunAgain: true } }), "no_index");
  assert.equal(runButtonState({ canManage: true, hasReadyIndex: true, scan: { status: "queued", stopped: true, canRunAgain: false } }), "cooldown");
  assert.equal(runButtonState({ canManage: true, hasReadyIndex: true, scan: { status: "queued", stopped: true, canRunAgain: true } }), "ready");
});

test("expert message: trimmed, 10 to 2000 characters, invisible characters removed", () => {
  assert.deepEqual(validateExpertMessage("  Can you help me with this?  "), { ok: true, message: "Can you help me with this?" });
  assert.equal(validateExpertMessage("too short").ok, false);
  assert.equal(validateExpertMessage("          ").ok, false);
  assert.equal(validateExpertMessage("x".repeat(2000)).ok, true);
  const long = validateExpertMessage("x".repeat(2001));
  assert.equal(long.ok, false);
  assert.match(!long.ok ? long.error : "", /under 2000 characters \(you wrote 2001\)/);
  assert.deepEqual(validateExpertMessage("Help\u202e me please"), { ok: true, message: "Help me please" });
});

test("live findings are labelled 'Found in your live database', never 'AI', and never ask for a live check", () => {
  assert.equal(originLabel("live", "high"), "Found in your live database");
  assert.equal(originLabel("live", "low"), "Found in your live database");
  assert.equal(needsLiveCheck({ detector: "live", confidence: "low" }), false);
});

// ───────────── live proof (Day 17, Prompt 4) ─────────────

const rows = (...results: ("proven" | "not_reproduced" | "inconclusive")[]) => results.map((result) => ({ result }));

test("the badge: status first, then the live check rows", () => {
  assert.equal(proofState("proven", rows("proven")), "proven");
  assert.equal(proofState("proven", rows("inconclusive")), "proven");
  assert.equal(proofState("open", rows("not_reproduced")), "not_reproduced");
  assert.equal(proofState("open", rows("inconclusive", "not_reproduced")), "not_reproduced");
  assert.equal(proofState("open", rows("inconclusive", "inconclusive")), "couldnt_check");
  assert.equal(proofState("open", []), "code_only");
  assert.equal(proofState("dismissed", []), "code_only");
});

test("the badge: an old proof on a reopened finding is history, not current", () => {
  assert.equal(proofState("open", rows("proven")), "code_only");
  assert.equal(proofState("open", rows("proven", "not_reproduced")), "code_only");
});

test("an unsure AI finding stops asking for a live check once one has looked", () => {
  assert.equal(needsLiveCheck({ detector: "agent", confidence: "low", status: "open", liveChecks: [] }), true);
  assert.equal(needsLiveCheck({ detector: "agent", confidence: "low", status: "open", liveChecks: rows("inconclusive") }), false);
});

test("the header line for live checks", () => {
  const scan = (liveStatus: "skipped" | "ran" | "failed", liveMessage: string | null = null) => ({ liveStatus, liveMessage });
  const header = (over: Partial<Parameters<typeof liveHeader>[0]>) => liveHeader({ enabled: true, active: false, scan: scan("ran"), provenCount: 7, ...over });
  assert.deepEqual(header({}), { text: "Live checks: ran · 7 proven", message: null, setUp: false });
  assert.deepEqual(header({ enabled: false }), { text: "Live checks: off", message: null, setUp: true });
  assert.equal(header({ active: true }).text, "Live checks: they run at the end of this audit");
  assert.equal(header({ scan: null }).text, "Live checks: on · they run with your next audit");
  assert.equal(header({ scan: scan("skipped") }).text, "Live checks: on · they run with your next audit");
  assert.deepEqual(header({ scan: scan("skipped", "Add your key.") }), { text: "Live checks: skipped", message: "Add your key.", setUp: false });
  assert.deepEqual(header({ scan: scan("failed", "Reconnect Supabase to run live checks") }), { text: "Live checks: failed", message: "Reconnect Supabase to run live checks", setUp: false });
  assert.match(header({ scan: scan("failed") }).message ?? "", /couldn't run/);
});

test("the badge: a live-only finding never says 'code evidence only', it has no code", () => {
  assert.equal(proofState("open", rows("proven"), "live"), "couldnt_check");
  assert.equal(proofState("open", [], "live"), "couldnt_check");
  assert.equal(proofState("open", rows("not_reproduced"), "live"), "not_reproduced");
  assert.equal(proofState("proven", rows("proven"), "live"), "proven");
});

const control = (over: Partial<Parameters<typeof fixControl>[0]> = {}) => fixControl({ canManage: true, status: "open", ruleId: "rls.disabled", fix: null, ...over });
const fixOf = (status: "awaiting_approval" | "failed" | "stale" | "merged", live: boolean, error: string | null = null) => ({ id: "f1", status, method: "template" as const, live, error });

test("the fix button follows the plan of the rule", () => {
  assert.equal(control().button, "template");
  assert.equal(control({ status: "proven" }).button, "template");
  assert.equal(control({ ruleId: "secrets.committed" }).button, "manual");
  assert.equal(control({ ruleId: "ai.no_rate_limit" }).button, "expert");
  assert.equal(control({ ruleId: "something.else" }).button, "agent");
});

test("no fix button for a member, for a finding that is not open or proven, or while a fix is live", () => {
  assert.equal(control({ canManage: false }).button, null);
  for (const status of ["dismissed", "fixing", "fixed"]) assert.equal(control({ status }).button, null, status);
  assert.equal(control({ fix: fixOf("awaiting_approval", true) }).button, null);
});

test("a template rule goes to the AI only after its template gave up", () => {
  assert.equal(control({ fix: fixOf("failed", false, TEMPLATE_GAVE_UP) }).button, "agent");
  assert.equal(control({ fix: fixOf("failed", false, "This took too long. Please try again.") }).button, "template");
  assert.equal(control({ fix: { ...fixOf("failed", false), method: "agent" as const } }).button, "agent");
});

test("members see the fix status; a failed fix says why and can be tried again", () => {
  assert.deepEqual(control({ canManage: false, fix: fixOf("awaiting_approval", true) }).link, { fixId: "f1", label: "Waiting for review" });
  const failed = control({ fix: fixOf("failed", false, "We couldn't read your code. Try again.") });
  assert.equal(failed.button, "template");
  assert.equal(failed.failure, "We couldn't read your code. Try again.");
  assert.equal(control({ fix: fixOf("merged", false) }).failure, null);
});
