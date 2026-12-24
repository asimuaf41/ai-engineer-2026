// The weekly digest's words, its week name, its escaping and its unsubscribe link. Inline fixtures (node --test can't load the
// shared barrel), dates fixed, so every state of the email table is pinned here.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReportV1 } from "@repo/ai/shared";
import { collectInputs } from "./collect.ts";
import { buildDigest, changeWords, fixedThisWeek, headlineFor, lineFor, MAX_APPS, scoreWeekAgo, type DigestInput } from "./digest-core.ts";
import { isoWeek } from "./iso-week.ts";
import { cleanSubject, escapeHtml, renderDigest } from "./render.ts";
import { signUnsubscribe, verifyUnsubscribe } from "./unsubscribe-token.ts";

const NOW = new Date("2026-12-21T08:00:00.000Z"); // a Monday
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const band = (score: number) => (score < 50 ? "Risky" : score < 85 ? "Needs work" : "Ready");

function report(overrides: Partial<ReportV1> = {}): ReportV1 {
  return {
    v: 1,
    app: { id: "app-1", name: "Vibe Notes", repo: null, site: null },
    score: { now: 80, previous: 74, first: 57 },
    lastAudit: null,
    activeAudit: null,
    trend: [
      { scanId: "s1", score: 57, at: daysAgo(21) },
      { scanId: "s2", score: 74, at: daysAgo(9) },
      { scanId: "s3", score: 80, at: daysAgo(1) },
    ],
    openTotal: 2,
    open: [
      {
        id: "f1", ruleId: "security.unsigned_webhook", area: "security", severity: "high", title: "Stripe webhook is not signed",
        summary: "", filePath: null, line: null, status: "open", detector: "agent", points: 12, isNew: false, proof: "code_only", fix: null,
      },
    ],
    fixed: [
      { id: "x1", area: "rls", severity: "critical", title: "Anyone can read profiles", fixedAt: daysAgo(2), points: 25, before: null, after: null, pr: null },
      { id: "x2", area: "performance", severity: "low", title: "Old fix", fixedAt: daysAgo(30), points: 2, before: null, after: null, pr: null },
      { id: "x3", area: "performance", severity: "low", title: "Undated fix", fixedAt: null, points: 2, before: null, after: null, pr: null },
    ],
    ...overrides,
  };
}

const app = (r: DigestInput["report"], name = "Vibe Notes"): DigestInput => ({ id: "app-1", name, href: "https://ship.test/o/acme/apps/app-1", report: r });

test("ISO weeks: Mondays, year edges and week 53", () => {
  assert.equal(isoWeek(NOW), "2026-W52");
  assert.equal(isoWeek(new Date("2026-12-18T23:59:59Z")), "2026-W51");
  assert.equal(isoWeek(new Date("2025-12-29T00:00:00Z")), "2026-W01"); // Monday before 1 Jan already belongs to 2026
  assert.equal(isoWeek(new Date("2027-01-01T12:00:00Z")), "2026-W53"); // a Friday: still 2026's week 53
  assert.equal(isoWeek(new Date("2027-01-04T00:00:00Z")), "2027-W01");
});

test("score a week ago = newest audit at least 7 days old; none = first week", () => {
  assert.equal(scoreWeekAgo(report(), NOW), 74);
  assert.equal(scoreWeekAgo(report({ trend: [{ scanId: "s3", score: 80, at: daysAgo(1) }] }), NOW), null);
  assert.equal(scoreWeekAgo(report({ trend: [{ scanId: "bad", score: 10, at: "not a date" }] }), NOW), null);
});

test("fixed this week: only dated fixes from the last 7 days", () => {
  assert.deepEqual(fixedThisWeek(report(), NOW), [{ title: "Anyone can read profiles", severity: "critical", points: 25 }]);
});

test("the 5-second line: score, change, fixes, worst problem", () => {
  const line = lineFor(app(report()), NOW, band);
  assert.equal(headlineFor(line), "Vibe Notes is 80/100, up 6 this week. Shipwright fixed 1 problem. Worst open one: Stripe webhook is not signed.");
});

test("never audited is words, never a 0", () => {
  const line = lineFor(app(report({ score: { now: null, previous: null, first: null }, trend: [] })), NOW, band);
  assert.equal(line.kind, "never");
  assert.equal(headlineFor(line), "Vibe Notes is not checked yet.");
  const { text, html } = renderDigest({ digest: buildDigest([app(report({ score: { now: null, previous: null, first: null }, trend: [] }))], NOW, band)!, orgName: "Acme", orgHref: "https://ship.test/o/acme", unsubscribeUrl: "https://ship.test/u" });
  assert.match(text, /Run your first audit/);
  assert.doesNotMatch(text, /\b0\/100/);
  assert.doesNotMatch(html, /\b0<span/);
});

test("first audit running, re-audit running", () => {
  const first = lineFor(app(report({ score: { now: null, previous: null, first: null }, activeAudit: { id: "a", status: "running", progress: 40, startedAt: daysAgo(0) } })), NOW, band);
  assert.equal(headlineFor(first), "Vibe Notes: the first audit is running.");
  const again = lineFor(app(report({ activeAudit: { id: "a", status: "queued", progress: 0, startedAt: daysAgo(0) } })), NOW, band);
  assert.ok(again.kind === "scored" && again.running);
});

test("all fixed is a celebration; down and no change are said honestly", () => {
  assert.match(headlineFor(lineFor(app(report({ open: [], openTotal: 0 })), NOW, band)), /No open problems\. Nice work\.$/);
  assert.equal(changeWords({ kind: "delta", delta: -4 }), "▼ down 4 this week");
  assert.equal(changeWords({ kind: "delta", delta: 0 }), "No change this week");
  assert.equal(changeWords({ kind: "first" }), "First week, no comparison yet");
});

test("a report that failed or is missing says so; the other apps still show", () => {
  const digest = buildDigest([app("failed", "Broken App"), app(report())], NOW, band);
  assert.ok(digest);
  assert.equal(digest.lines[0]?.kind, "failed");
  assert.equal(digest.lines[1]?.kind, "scored");
  assert.equal(lineFor(app(null), NOW, band).kind, "failed");
});

test("no apps = no email; more than 5 apps = +N more", () => {
  assert.equal(buildDigest([], NOW, band), null);
  const many = Array.from({ length: MAX_APPS + 2 }, (_, i) => app(report(), `App ${i + 1}`));
  const digest = buildDigest(many, NOW, band);
  assert.ok(digest);
  assert.equal(digest.lines.length, MAX_APPS);
  assert.equal(digest.moreApps, 2);
  assert.equal(digest.subject, "App 1: 80/100 (+6) and 6 more apps this week");
});

test("untrusted text is escaped in the HTML and can't break the subject header", () => {
  assert.equal(escapeHtml(`<a href=x onclick="a">&'`), "&lt;a href=x onclick=&quot;a&quot;&gt;&amp;&#39;");
  const evil = report({ open: [{ ...report().open[0]!, title: "<script>alert(1)</script>" }] });
  const { html, subject } = renderDigest({ digest: buildDigest([app(evil, "Bad\r\nBcc: x@y.z")], NOW, band)!, orgName: "<b>Acme</b>", orgHref: "https://ship.test/o/acme", unsubscribeUrl: "https://ship.test/u?t=a&b" });
  assert.doesNotMatch(html, /<script>|<b>Acme/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /u\?t=a&amp;b/);
  assert.doesNotMatch(subject, /[\r\n]/);
  assert.equal(cleanSubject("a\r\nb"), "a b");
});

test("the admin read is fenced: an app of another org is never read, a failed read doesn't stop the rest", async () => {
  const read: string[] = [];
  const inputs = await collectInputs("org-a", {
    listApps: async () => [
      { id: "a1", orgId: "org-a", name: "Mine" },
      { id: "b1", orgId: "org-b", name: "Not mine" },
      { id: "a2", orgId: "org-a", name: "Broken" },
    ],
    readReport: async (appId) => {
      read.push(appId);
      if (appId === "a2") throw new Error("db down");
      return report();
    },
    appHref: (appId) => `https://ship.test/o/acme/apps/${appId}`,
  });
  assert.deepEqual(read, ["a1", "a2"]);
  assert.deepEqual(inputs.map((input) => [input.name, input.report === "failed" ? "failed" : "ok"]), [["Mine", "ok"], ["Broken", "failed"]]);
});

test("unsubscribe links: only our signature works, for exactly that org and user", () => {
  const secret = "s".repeat(32);
  const org = "aaaaaaaa-0000-0000-0000-000000000001";
  const user = "11111111-1111-1111-1111-111111111111";
  const token = signUnsubscribe(org, user, secret);
  assert.deepEqual(verifyUnsubscribe(token, secret), { orgId: org, userId: user });
  assert.equal(verifyUnsubscribe(token, "t".repeat(32)), null);
  assert.equal(verifyUnsubscribe(token.replace(user, "22222222-2222-2222-2222-222222222222"), secret), null);
  assert.equal(verifyUnsubscribe("not.a.token", secret), null);
  assert.equal(verifyUnsubscribe(`${token}.extra`, secret), null);
  assert.equal(verifyUnsubscribe(undefined, secret), null);
});
