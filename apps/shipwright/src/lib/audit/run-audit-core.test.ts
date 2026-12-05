import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { AgentResult } from "./agents/types.ts";
import { DEFAULT_LIMITS } from "./agents/types.ts";
import { AREAS, type Area } from "./catalog.ts";
import type { AgentRunPatch } from "./db.ts";
import { runAuditCore, type AuditDeps, type AuditInput } from "./run-audit-core.ts";
import { finding } from "./test-findings.ts";

const input: AuditInput = { orgId: "org", appId: "app", scanId: "scan", indexId: "idx", areas: [...AREAS] };

const result = (area: Area, over: Partial<AgentResult> = {}): AgentResult => ({
  area,
  status: "succeeded",
  findings: [],
  dropped: 0,
  steps: 5,
  usage: { inputTokens: 1000, outputTokens: 200, inputTokenDetails: { noCacheTokens: 400, cacheReadTokens: 600, cacheWriteTokens: 0 } },
  costUsd: 0.1,
  promptVersion: `${area}@1`,
  model: "fake-model",
  injectionNoticed: false,
  summary: "done",
  ...over,
});

// Fake deps that write every call into `log`, in order. `over` replaces any of them.
function fakes(over: Partial<AuditDeps> = {}) {
  const log: string[] = [];
  const patches: { agent: Area; patch: AgentRunPatch }[] = [];
  const usage: { agent: Area; tokens: number; costUsd: number }[] = [];
  const audits: Record<string, number | string>[] = [];
  const saved: string[][] = [];
  const finishes: { status: string; error?: string | undefined }[] = [];
  let live = 0;
  let peak = 0;
  const deps: AuditDeps = {
    aiConfigured: true,
    modelId: "fake-model",
    specialists: Object.fromEntries(AREAS.map((area) => [area, { area, prompt: { version: `${area}@1`, text: "x" }, limits: { ...DEFAULT_LIMITS } }])) as AuditDeps["specialists"],
    loadInputs: async () => {
      log.push("load");
      return { files: [], chunksByPath: new Map(), filesTruncated: false, chunksTruncated: false };
    },
    runRules: () => {
      log.push("rules");
      return [finding({ rule_id: "rls.disabled", area: "rls", detector: "rule", severity: "critical", file_path: "supabase/migrations/1.sql" })];
    },
    saveFindings: async (findings) => {
      log.push(`save:${findings.length}`);
      saved.push(findings.map((f) => f.rule_id));
      return findings.length;
    },
    updateAgentRun: async (agent, patch) => {
      log.push(`run:${agent}:${patch.status ?? "-"}`);
      patches.push({ agent, patch });
    },
    runAgent: async (config, _inputs, _signal, onStepCost) => {
      live += 1;
      peak = Math.max(peak, live);
      await new Promise((resolve) => setTimeout(resolve, 2));
      live -= 1;
      const done = result(config.area);
      onStepCost(done.costUsd);
      return done;
    },
    recordUsage: async (row) => {
      log.push(`usage:${row.agent}`);
      usage.push({ agent: row.agent, tokens: row.tokens, costUsd: row.costUsd });
    },
    recordAudit: async (action, metadata) => {
      log.push(`audit:${action}`);
      audits.push(metadata);
    },
    finishScan: async (status, error) => {
      log.push(`finish:${status}`);
      finishes.push({ status, error });
      return status === "succeeded" ? 82 : 0;
    },
    runLive: async () => {
      log.push("live");
    },
    liveFailed: async () => {
      log.push("live:failed");
    },
    now: () => Date.now(),
    ...over,
  };
  return { deps, log, patches, usage, audits, saved, finishes, peak: () => peak };
}

const countOf = (log: string[], prefix: string) => log.filter((line) => line.startsWith(prefix)).length;

test("order: load, rules, save rule findings, agents, save agent findings, usage, live checks, finish, audit log", async () => {
  const f = fakes({
    runAgent: async (config) => result(config.area, { findings: config.area === "security" ? [finding({ rule_id: "auth.idor" })] : [] }),
  });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.status, "succeeded");
  const log = f.log;
  const at = (text: string) => log.findIndex((line) => line === text);
  assert.deepEqual(log.slice(0, 3), ["load", "rules", "save:1"]);
  assert.ok(at("save:1") < log.findIndex((line) => line.startsWith("run:") && line.endsWith(":running")));
  const lastAgentWrite = Math.max(...log.map((line, i) => (line.startsWith("run:") ? i : -1)));
  const firstUsage = log.findIndex((line) => line.startsWith("usage:"));
  const lastUsage = Math.max(...log.map((line, i) => (line.startsWith("usage:") ? i : -1)));
  assert.ok(firstUsage > lastAgentWrite); // usage comes after the agents...
  assert.equal(log[lastUsage + 1], "save:1"); // ...and BEFORE the agent findings are saved (one: auth.idor)
  assert.deepEqual(log.slice(lastUsage + 2), ["live", "finish:succeeded", "audit:audit.finished"]);
  assert.equal(countOf(log, "finish:"), 1);
});

test("agents: all five run, each goes running then succeeded, and the numbers are saved", async () => {
  const f = fakes();
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.agents.length, AREAS.length);
  for (const area of AREAS) {
    const mine = f.patches.filter((p) => p.agent === area);
    assert.deepEqual(mine.map((p) => p.patch.status), ["running", "succeeded"]);
    const [start, end] = [mine[0]?.patch, mine[1]?.patch];
    assert.equal(start?.model, "fake-model");
    assert.equal(start?.promptVersion, `${area}@1`);
    assert.ok(start?.startedAt instanceof Date);
    assert.deepEqual(
      { steps: end?.steps, inputTokens: end?.inputTokens, outputTokens: end?.outputTokens, cachedTokens: end?.cachedTokens, costUsd: end?.costUsd, findingsCount: end?.findingsCount, droppedCount: end?.droppedCount },
      { steps: 5, inputTokens: 1000, outputTokens: 200, cachedTokens: 600, costUsd: 0.1, findingsCount: 0, droppedCount: 0 },
    );
    assert.ok(end?.finishedAt instanceof Date);
  }
  assert.equal(f.peak(), 4); // in parallel
  assert.equal(outcome.costUsd, 0.5);
  assert.equal(outcome.score, 82);
});

test("agents: no more than the concurrency option run at once", async () => {
  const f = fakes();
  await runAuditCore(input, f.deps, { concurrency: 2 });
  assert.equal(f.peak(), 2);
});

test("usage: one row per agent that ran, with tokens = input + output", async () => {
  const f = fakes();
  await runAuditCore(input, f.deps);
  assert.equal(f.usage.length, AREAS.length);
  assert.ok(f.usage.every((row) => row.tokens === 1200 && row.costUsd === 0.1));
});

test("usage: a failure to write usage is logged and does not fail the audit", async () => {
  const f = fakes({ recordUsage: async () => Promise.reject(new Error("db down")) });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.status, "succeeded");
  assert.deepEqual(f.finishes.map((x) => x.status), ["succeeded"]);
});

test("audit log: counts, score and cost, and nothing that looks like code", async () => {
  const f = fakes();
  await runAuditCore(input, f.deps);
  assert.deepEqual(f.audits, [{ status: "succeeded", score: 82, findings: 1, security_findings: 0, rls_findings: 1, performance_findings: 0, ai_cost_findings: 0, supabase_config_findings: 0, agents_run: 5, agents_skipped: 0, cost_usd: 0.5 }]);
});

test("no AI key: rules only, all agents skipped, the scan still succeeds, no usage rows", async () => {
  let agentCalls = 0;
  const f = fakes({
    aiConfigured: false,
    runAgent: async (config) => {
      agentCalls += 1;
      return result(config.area);
    },
  });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.status, "succeeded");
  assert.equal(agentCalls, 0);
  assert.deepEqual(outcome.skipped.sort(), [...AREAS].sort());
  assert.equal(f.patches.filter((p) => p.patch.status === "skipped").length, AREAS.length);
  assert.match(f.patches[0]?.patch.error ?? "", /isn't switched on/);
  assert.equal(f.usage.length, 0);
  assert.equal(outcome.findings.length, 1); // the rule finding
  assert.deepEqual(f.finishes.map((x) => x.status), ["succeeded"]);
});

test("one agent fails: the others finish, the scan still succeeds, the failure is on its row", async () => {
  const f = fakes({
    runAgent: async (config) => (config.area === "rls" ? result("rls", { status: "failed", error: "The database access check couldn't finish. Try again in a few minutes." }) : result(config.area)),
  });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.status, "succeeded");
  const rls = f.patches.filter((p) => p.agent === "rls").at(-1)?.patch;
  assert.equal(rls?.status, "failed");
  assert.match(rls?.error ?? "", /couldn't finish/);
});

test("one agent THROWS: it is marked failed in plain English, the others and the scan are fine", async () => {
  const f = fakes({
    runAgent: async (config) => {
      if (config.area === "performance") throw new Error("secret detail from the repo: sk-live-123");
      return result(config.area);
    },
  });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.status, "succeeded");
  assert.equal(outcome.agents.length, AREAS.length - 1);
  const row = f.patches.filter((p) => p.agent === "performance").at(-1)?.patch;
  assert.equal(row?.status, "failed");
  assert.match(row?.error ?? "", /performance check stopped before it finished/);
  assert.ok(!(row?.error ?? "").includes("sk-live"));
});

test("budget: an agent that starts after the audit passed $2.50 is skipped", async () => {
  const f = fakes({
    runAgent: async (config, _inputs, _signal, onStepCost) => {
      onStepCost(3);
      return result(config.area, { costUsd: 3 });
    },
  });
  const outcome = await runAuditCore(input, f.deps, { concurrency: 1 });
  assert.equal(outcome.agents.length, 1); // the first one ran, cost $3, the other three were skipped
  assert.equal(outcome.skipped.length, AREAS.length - 1);
  const skippedRow = f.patches.find((p) => p.patch.status === "skipped")?.patch;
  assert.match(skippedRow?.error ?? "", /cost limit/);
  assert.equal(outcome.status, "succeeded");
});

test("budget: exactly $2.50 is not over the limit", async () => {
  const f = fakes({
    runAgent: async (config, _inputs, _signal, onStepCost) => {
      onStepCost(2.5);
      return result(config.area, { costUsd: 2.5 });
    },
  });
  const outcome = await runAuditCore(input, f.deps, { concurrency: 1, budgetUsd: 2.5 });
  // After the first agent the audit has cost exactly $2.50: that is not MORE than the limit, so the second one still runs.
  // After the second ($5.00) the other two are skipped.
  assert.equal(outcome.agents.length, 2);
  assert.equal(outcome.skipped.length, AREAS.length - 2);
});

test("time: after the abort time every agent gets the signal, the scan is still closed (as failed, since no agent finished), and nothing hangs", async () => {
  const seen: boolean[] = [];
  const f = fakes({
    runAgent: (config, _inputs, signal) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          seen.push(signal.aborted);
          resolve(result(config.area, { status: "failed", error: "The check couldn't finish. Try again in a few minutes." }));
        });
      }),
  });
  const outcome = await runAuditCore(input, f.deps, { abortAfterMs: 20 });
  assert.deepEqual(seen, [true, true, true, true]);
  assert.equal(outcome.status, "failed");
  assert.deepEqual(f.finishes.map((x) => x.status), ["failed"]);
});

test("time: an agent that has not started when time is up is skipped, not started", async () => {
  const f = fakes({ runAgent: (config, _inputs, signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve(result(config.area, { status: "failed", error: "x" })))) });
  const outcome = await runAuditCore(input, f.deps, { abortAfterMs: 15, concurrency: 1 });
  assert.equal(outcome.agents.length, 1);
  assert.equal(outcome.skipped.length, AREAS.length - 1);
  assert.match(f.patches.find((p) => p.patch.status === "skipped")?.patch.error ?? "", /ran out of time/);
});

test("merge inside the audit: an agent finding on the same rule and file as a rule finding is not saved", async () => {
  const f = fakes({
    runAgent: async (config) =>
      result(config.area, {
        findings:
          config.area === "rls"
            ? [finding({ rule_id: "rls.disabled", area: "rls", file_path: "supabase/migrations/1.sql", severity: "critical" }), finding({ rule_id: "rls.other", area: "rls", file_path: "supabase/migrations/2.sql" })]
            : [],
      }),
  });
  const outcome = await runAuditCore(input, f.deps);
  assert.deepEqual(f.saved, [["rls.disabled"], ["rls.other"]]);
  assert.equal(outcome.findings.length, 2);
});

test("failure: loading the inputs fails -> the scan is finished as failed with a plain message, nothing else is written", async () => {
  const f = fakes({ loadInputs: async () => Promise.reject(Object.assign(new Error("secret"), { code: "57014" })) });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.status, "failed");
  assert.deepEqual(f.log, ["finish:failed"]);
  assert.match(f.finishes[0]?.error ?? "", /couldn't read your code index/);
  assert.ok(!(outcome.error ?? "").includes("secret"));
});

test("failure: the rules throw -> failed", async () => {
  const f = fakes({
    runRules: () => {
      throw new Error("bug");
    },
  });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.status, "failed");
  assert.match(f.finishes[0]?.error ?? "", /rule checks couldn't finish/);
  assert.equal(countOf(f.log, "run:"), 0);
});

test("failure: saving the rule findings throws -> failed, no agent runs", async () => {
  const f = fakes({ saveFindings: async () => Promise.reject(new Error("db")) });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.status, "failed");
  assert.equal(countOf(f.log, "run:"), 0);
  assert.match(f.finishes[0]?.error ?? "", /couldn't save the results/);
});

test("failure: saving the agent findings throws -> failed (the rule findings stay saved)", async () => {
  let calls = 0;
  const f = fakes({
    saveFindings: async (findings) => {
      calls += 1;
      if (calls === 2) throw new Error("db");
      return findings.length;
    },
  });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.status, "failed");
  assert.deepEqual(f.finishes.map((x) => x.status), ["failed"]);
});

test("failure: if even finishing the scan fails, the audit returns (never throws)", async () => {
  const f = fakes({ loadInputs: async () => Promise.reject(new Error("x")), finishScan: async () => Promise.reject(new Error("db down")) });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.status, "failed");
});

test("finish: exactly one finish_scan call in every path", async () => {
  for (const over of [{}, { aiConfigured: false }, { runRules: () => { throw new Error("x"); } }] as Partial<AuditDeps>[]) {
    const f = fakes(over);
    await runAuditCore(input, f.deps);
    assert.equal(f.finishes.length, 1);
  }
});

test("usage: the cost is on the bill even when saving the agent findings fails", async () => {
  let calls = 0;
  const f = fakes({
    saveFindings: async (findings) => {
      calls += 1;
      if (calls === 2) throw new Error("db");
      return findings.length;
    },
  });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.status, "failed");
  assert.equal(f.usage.length, AREAS.length);
});

test("agent row: if the last write fails once it is tried again, so the page does not show 'running' for ever", async () => {
  const failedOnce = new Set<string>();
  const f = fakes({
    updateAgentRun: async (agent, patch) => {
      if (patch.status === "succeeded" && !failedOnce.has(agent)) {
        failedOnce.add(agent);
        throw new Error("blip");
      }
      f.patches.push({ agent, patch });
    },
  });
  await runAuditCore(input, f.deps);
  for (const area of AREAS) assert.equal(f.patches.filter((p) => p.agent === area && p.patch.status === "succeeded").length, 1, area);
});

test("budget: agents running together are all told to stop when their combined cost passes the cap", async () => {
  let sawAbort = 0;
  const f = fakes({
    runAgent: (config, _inputs, signal, onStepCost) =>
      new Promise((resolve) => {
        const stop = () => {
          sawAbort += 1;
          resolve(result(config.area, { status: "succeeded" }));
        };
        // An agent that starts after the cap was hit gets a signal that is already aborted (like a real call would).
        if (signal.aborted) return stop();
        signal.addEventListener("abort", stop);
        onStepCost(1); // four agents, $1 each: the third step pushes the total past $2.50
      }),
  });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(sawAbort, 4);
  assert.equal(outcome.status, "succeeded");
});

test("all AI agents failed: the scan is finished as failed with a plain message (no score that reads as 'no issues'); the rule findings stay saved", async () => {
  const f = fakes({ runAgent: async (config) => result(config.area, { status: "failed", error: "The check couldn't finish. Try again in a few minutes." }) });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.status, "failed");
  assert.match(outcome.error ?? "", /None of the AI checks could finish/);
  assert.deepEqual(f.finishes.map((x) => x.status), ["failed"]);
  assert.equal(f.saved[0]?.length, 1); // the rule finding was saved before the agents ran
  assert.equal(outcome.findings.length, 1);
});

test("one agent finished and three failed: still a succeeded scan (the page shows which ones failed)", async () => {
  const f = fakes({ runAgent: async (config) => (config.area === "security" ? result("security") : result(config.area, { status: "failed", error: "x" })) });
  const outcome = await runAuditCore(input, f.deps);
  assert.equal(outcome.status, "succeeded");
});

test("AI on but no agent could even start (out of time): failed, with a message that says so", async () => {
  const f = fakes({
    loadInputs: async () => {
      await new Promise((resolve) => setTimeout(resolve, 15)); // the 5 ms timer fires while the code index is still being read
      return { files: [], chunksByPath: new Map(), filesTruncated: false, chunksTruncated: false };
    },
  });
  const outcome = await runAuditCore(input, f.deps, { abortAfterMs: 5 });
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.agents.length, 0);
  assert.match(outcome.error ?? "", /ran out of time or budget/);
  assert.deepEqual(f.finishes.map((x) => x.status), ["failed"]);
});

test("live checks: 60 s at most, and only what is left before the 280 s mark", async () => {
  for (const [usedBefore, expected] of [[0, 60_000], [220_000, 60_000], [250_000, 30_000], [290_000, -10_000]] as const) {
    let clock = 0;
    const given: number[] = [];
    const f = fakes({
      aiConfigured: false,
      now: () => clock,
      loadInputs: async () => {
        clock = usedBefore;
        return { files: [], chunksByPath: new Map(), filesTruncated: false, chunksTruncated: false };
      },
      runLive: async (timeMs) => void given.push(timeMs),
    });
    await runAuditCore(input, f.deps);
    assert.deepEqual(given, [expected], `used ${usedBefore}`);
  }
});

test("live checks: when they throw, the audit still succeeds and the live status is recorded as failed", async () => {
  const warn = mock.method(console, "warn", () => {});
  try {
    const f = fakes({ runLive: async () => Promise.reject(new Error("boom")) });
    const outcome = await runAuditCore(input, f.deps);
    assert.equal(outcome.status, "succeeded");
    assert.equal(outcome.error, undefined);
    assert.deepEqual(f.log.slice(-3), ["live:failed", "finish:succeeded", "audit:audit.finished"]);
  } finally {
    warn.mock.restore();
  }
});

test("live checks: even if recording the failure fails, the scan is finished", async () => {
  const warn = mock.method(console, "warn", () => {});
  try {
    const f = fakes({ runLive: async () => Promise.reject(new Error("boom")), liveFailed: async () => Promise.reject(new Error("db")) });
    const outcome = await runAuditCore(input, f.deps);
    assert.equal(outcome.status, "succeeded");
    assert.equal(f.finishes.length, 1);
  } finally {
    warn.mock.restore();
  }
});

test("live checks: they run even when no AI check worked (the rule findings are saved)", async () => {
  const warn = mock.method(console, "warn", () => {});
  try {
    const f = fakes({ runAgent: async () => Promise.reject(new Error("down")) });
    const outcome = await runAuditCore(input, f.deps);
    assert.equal(outcome.status, "failed");
    assert.ok(f.log.indexOf("live") < f.log.indexOf("finish:failed"));
  } finally {
    warn.mock.restore();
  }
});

test("live checks: a step that never comes back is given up on, and the scan is still finished", async () => {
  const warn = mock.method(console, "warn", () => {});
  try {
    let clock = 0;
    const f = fakes({
      aiConfigured: false,
      now: () => clock,
      loadInputs: async () => {
        clock = 280_000; // no time left, so only the short extra wait applies
        return { files: [], chunksByPath: new Map(), filesTruncated: false, chunksTruncated: false };
      },
      runLive: () => new Promise<void>(() => {}),
    });
    const outcome = await runAuditCore(input, f.deps, { liveGraceMs: 10 });
    assert.equal(outcome.status, "succeeded");
    assert.deepEqual(f.log.slice(-3), ["live:failed", "finish:succeeded", "audit:audit.finished"]);
  } finally {
    warn.mock.restore();
  }
});
