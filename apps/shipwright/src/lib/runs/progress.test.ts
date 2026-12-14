import assert from "node:assert/strict";
import { test } from "node:test";
import { announcement, elapsedLabel, fixCardTitle, fixRunStatus, groupSteps, isFinal, prJobState, progressPercent, stepNote, toScanStatus, toStepStatus, type RunSnapshot, type RunStepRow, type RunStepStatus } from "./progress.ts";

const row = (step: string, position: number, status: RunStepStatus = "queued", detail: string | null = null): RunStepRow => ({ step, label: `Label ${step}`, position, status, detail, attempt: 0 });

const STEPS = [row("claim", 0), row("rules", 1), row("agent:security", 2), row("agent:rls", 3), row("live", 4), row("finish", 5)];

test("groupSteps: agent steps become one group at the place of the first one, in position order", () => {
  const items = groupSteps([...STEPS].reverse());
  assert.deepEqual(
    items.map((item) => (item.kind === "group" ? `group(${item.steps.map((s) => s.step).join(",")})` : item.step.step)),
    ["claim", "rules", "group(agent:security,agent:rls)", "live", "finish"],
  );
  const group = items[2];
  assert.equal(group?.kind === "group" ? group.title : "", "AI review (in parallel)");
});

test("progressPercent: done and skipped count, a good end is 100, no steps is 0", () => {
  const scan = { status: "running", startedAt: null, finishedAt: null } as const;
  assert.equal(progressPercent({ scan, steps: [] }), 0);
  const steps = [row("claim", 0, "done"), row("rules", 1, "skipped"), row("live", 2, "running"), row("finish", 3, "retrying")];
  assert.equal(progressPercent({ scan, steps }), 50);
  assert.equal(progressPercent({ scan: { ...scan, status: "succeeded" }, steps }), 100);
  const canceled: RunSnapshot = { scan: { ...scan, status: "canceled" }, steps: steps.map((s) => ({ ...s, status: "canceled" })) };
  assert.equal(progressPercent(canceled), 0);
});

test("isFinal: only succeeded, failed and canceled", () => {
  assert.deepEqual((["queued", "running", "succeeded", "failed", "canceled"] as const).map(isFinal), [false, false, true, true, true]);
});

test("unknown database values never crash the card", () => {
  assert.equal(toStepStatus("weird"), "queued");
  assert.equal(toStepStatus("retrying"), "retrying");
  assert.equal(toScanStatus("weird"), "failed");
});

test("stepNote: plain English for the hard states, the detail otherwise", () => {
  assert.equal(stepNote(row("a", 0, "retrying", "secret text")), "Trying again");
  assert.equal(stepNote(row("a", 0, "failed", "model said no")), "Couldn't check this time");
  assert.equal(stepNote(row("a", 0, "skipped", "Budget reached")), "Budget reached");
  assert.equal(stepNote(row("a", 0, "skipped")), "Skipped");
  assert.equal(stepNote(row("a", 0, "canceled")), "Stopped");
  assert.equal(stepNote(row("a", 0, "running", "Reading 12 files")), "Reading 12 files");
  assert.equal(stepNote(row("a", 0, "queued")), null);
});

test("announcement: silent on the first look and when nothing changed, otherwise only the changes", () => {
  assert.equal(announcement([], STEPS), "");
  assert.equal(announcement(STEPS, STEPS), "");
  const next = STEPS.map((s) => (s.step === "claim" ? { ...s, status: "done" as const } : s.step === "rules" ? { ...s, status: "running" as const } : s));
  assert.equal(announcement(STEPS, next), "Label claim: done. Label rules: started.");
  const retry = next.map((s) => (s.step === "rules" ? { ...s, status: "retrying" as const } : s));
  assert.equal(announcement(next, retry), "Label rules: trying again.");
});

test("elapsedLabel: waiting, seconds, minutes, and it stops at the end", () => {
  const start = "2026-12-12T10:00:00Z";
  const at = (s: number) => Date.parse(start) + s * 1000;
  assert.equal(elapsedLabel(null, at(5)), "Waiting to start");
  assert.equal(elapsedLabel("not a date", at(5)), "Waiting to start");
  assert.equal(elapsedLabel(start, at(42)), "42 s");
  assert.equal(elapsedLabel(start, at(185)), "3 min 05 s");
  assert.equal(elapsedLabel(start, at(-5)), "0 s");
  assert.equal(elapsedLabel(start, at(999), "2026-12-12T10:01:10Z"), "1 min 10 s");
});

test("a fix run: the job going, done, or over badly", () => {
  assert.equal(fixRunStatus("generating", []), "running");
  assert.equal(fixRunStatus("approved", [row("stale_check", 0, "done"), row("open_pr", 1, "running")]), "running");
  // The pull-request step failed (for example a missing permission) but the fix is still approved: the card ends, the page tells why.
  assert.equal(fixRunStatus("approved", [row("open_pr", 1, "failed")]), "failed");
  for (const status of ["awaiting_approval", "opened", "merged", "closed"]) assert.equal(fixRunStatus(status, []), "succeeded", status);
  for (const status of ["failed", "stale", "discarded", "who-knows", undefined]) assert.equal(fixRunStatus(status, []), "failed", String(status));
});

test("the headline of a fix card follows its steps", () => {
  assert.equal(fixCardTitle([row("read", 0), row("write", 1), row("check", 2)]), "Making your fix");
  assert.equal(fixCardTitle([row("read", 0), row("stale_check", 3), row("open_pr", 4)]), "Opening your pull request");
});

test("the pull-request job of an approved fix", () => {
  assert.equal(prJobState([row("read", 0, "done"), row("write", 1, "done"), row("check", 2, "done")]), "none");
  assert.equal(prJobState([row("check", 2, "done"), row("stale_check", 3, "done"), row("open_pr", 4, "running")]), "running");
  assert.equal(prJobState([row("stale_check", 3, "done"), row("open_pr", 4, "failed")]), "stopped");
});
