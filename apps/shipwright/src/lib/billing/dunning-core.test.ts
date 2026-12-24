// The two "payment failed" emails. Everything outside (database, email provider, Inngest) is a fake, so the rules are tested as they are.
import assert from "node:assert/strict";
import test from "node:test";
import { type DunningData, type DunningDeps, type DunningStep, type DunningTarget, pastDueKey, renderDunning, runDunningWith, sendDunningWith } from "./dunning-core.ts";

const DATA: DunningData = { orgId: "org", appId: "app", subscriptionId: "sub_1", periodEnd: "2027-01-19T00:00:00.000Z" };
const TARGET: DunningTarget = { appId: "app", appName: "Acme CRM", orgName: "Acme", orgSlug: "acme", status: "past_due", endsAt: "2027-01-19T00:00:00+00:00", userIds: ["u1", "u2"] };

function world(over: Partial<DunningDeps> = {}) {
  let target: DunningTarget | null = TARGET;
  const sent: { to: string; key: string; subject: string }[] = [];
  const done = new Set<string>();
  const deps: DunningDeps = {
    target: async () => target,
    claim: async ({ step, userId }) => (done.has(`${step}:${userId}`) ? "done" : "new"),
    emailOf: async (userId) => `${userId}@acme.test`,
    send: async ({ to, subject }, key) => {
      sent.push({ to, key, subject });
      return "em_1";
    },
    markSent: async ({ step, userId }) => void done.add(`${step}:${userId}`),
    billingUrl: (slug, appId) => `https://example.test/o/${slug}/apps/${appId}/billing`,
    log: () => {},
    ...over,
  };
  return { deps, sent, setTarget: (next: DunningTarget | null) => (target = next) };
}

// A step tool that remembers results by id, the way Inngest does on a replay.
function steps(onSleep: () => void = () => {}) {
  const memory = new Map<string, unknown>();
  const slept: string[] = [];
  const step: DunningStep = {
    async run(id, work) {
      if (!memory.has(id)) memory.set(id, await work());
      return memory.get(id) as Awaited<ReturnType<typeof work>>;
    },
    async sleep(id, time) {
      if (memory.has(id)) return;
      memory.set(id, true);
      slept.push(`${id}:${time}`);
      onSleep();
    },
  };
  return { step, slept };
}

test("the key is pastdue-<subscriptionId>-<periodEnd>", () => {
  assert.equal(pastDueKey("sub_1", DATA.periodEnd), "pastdue-sub_1-1800316800");
});

test("still past_due after 3 days: two emails to each owner and admin, with different keys", async () => {
  const w = world();
  const s = steps();
  await runDunningWith(w.deps, s.step, DATA);
  assert.deepEqual(s.slept, ["wait-3-days:3d"]);
  assert.deepEqual(w.sent.map((m) => m.key), [
    "pastdue-sub_1-1800316800-u1",
    "pastdue-sub_1-1800316800-u2",
    "pastdue-sub_1-1800316800-2-u1",
    "pastdue-sub_1-1800316800-2-u2",
  ]);
});

test("paid before day 3: one email each, no reminder", async () => {
  const w = world();
  await runDunningWith(w.deps, steps(() => w.setTarget({ ...TARGET, status: "active" })).step, DATA);
  assert.equal(w.sent.length, 2);
});

test("a replay, and a second run of the same event, send nothing more", async () => {
  const w = world();
  const s = steps();
  await runDunningWith(w.deps, s.step, DATA);
  await runDunningWith(w.deps, s.step, DATA); // Inngest replays with the saved step results
  await runDunningWith(w.deps, steps().step, DATA); // a new run after Inngest forgot the event id: the claim says done
  assert.equal(w.sent.length, 4);
});

test("not past_due at send time, another period, or gone: nothing", async () => {
  for (const target of [{ ...TARGET, status: "active" }, { ...TARGET, status: "canceled" }, { ...TARGET, endsAt: "2027-02-19T00:00:00Z" }, null]) {
    const w = world();
    w.setTarget(target);
    assert.equal((await sendDunningWith(w.deps, DATA, 1)).outcome, "not_past_due");
    assert.equal(w.sent.length, 0);
  }
});

test("one refused address does not stop the others; a retryable error is thrown", async () => {
  const sent: string[] = [];
  const refused = Object.assign(new Error("bad address"), { retry: false });
  const w = world({
    send: async ({ to }) => {
      if (to.startsWith("u1")) throw refused;
      sent.push(to);
      return "em";
    },
  });
  assert.deepEqual(await sendDunningWith(w.deps, DATA, 1), { outcome: "sent", sent: 1 });
  assert.deepEqual(sent, ["u2@acme.test"]);
  const busy = world({
    send: async () => {
      throw Object.assign(new Error("rate limit"), { retry: true });
    },
  });
  await assert.rejects(() => sendDunningWith(busy.deps, DATA, 1));
});

test("an old half-finished claim is never sent again", async () => {
  const w = world({ claim: async () => "stale" });
  assert.deepEqual(await sendDunningWith(w.deps, DATA, 1), { outcome: "sent", sent: 0 });
});

test("the email: the app, the button to our billing page, no price, customer text escaped", () => {
  const email = renderDunning({ step: 1, appName: "<b>CRM</b>", orgName: "Acme", billingUrl: "https://example.test/o/acme/apps/a/billing" });
  assert.match(email.subject, /payment failed/i);
  assert.ok(email.html.includes("&lt;b&gt;CRM&lt;/b&gt;"));
  assert.ok(!email.html.includes("<b>CRM</b>"));
  assert.ok(email.text.includes("https://example.test/o/acme/apps/a/billing"));
  assert.ok(!email.text.includes("$"));
  assert.match(renderDunning({ step: 2, appName: "CRM", orgName: "Acme", billingUrl: "https://x.test" }).subject, /Reminder/);
});
