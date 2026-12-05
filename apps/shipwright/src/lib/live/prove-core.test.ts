import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createBudget } from "./limits.ts";
import { liveFindingRow } from "./live-finding.ts";
import { proveFindingsCore, type ProveDeps, type StoredFinding } from "./prove-core.ts";
import { openRows } from "./test-helpers.ts";
import { LiveAuthError, type LiveTarget } from "./types.ts";

const SECRET_ROW = "FAKE_PRIVATE_NOTE_BODY";
const KEY = "sb_publishable_your-key-here";

const finding = (id: string, ruleId: string, symbol: string | null, over: Partial<StoredFinding> = {}): StoredFinding => ({ id, ruleId, symbol, status: "open", detector: "rule", ...over });
const VIBE: StoredFinding[] = [
  finding("f1", "rls.disabled", "profiles"),
  finding("f2", "rls.policy_always_true", "notes"),
  finding("f3", "rls.user_metadata_in_policy", "team_settings"),
  finding("f4", "rls.definer_no_search_path", "make_me_admin"),
  finding("f5", "rls.privilege_escalation", "make_me_admin", { detector: "agent" }),
  finding("f6", "perf.missing_fk_index", "notes.author_id"),
  finding("f7", "perf.missing_fk_index", "team_settings.owner_id"),
];

// A Data API that answers with customer data in a header and a body, to prove we never keep any of it.
function dataApi() {
  const requests: { method: string; url: string; headers: Record<string, string> }[] = [];
  let bodyReads = 0;
  const send = (async (url: string, init?: RequestInit) => {
    requests.push({ method: init?.method ?? "GET", url: String(url), headers: init?.headers as Record<string, string> });
    const response = new Response(null, { status: 200, headers: { "content-range": "0-2/3", "x-sample": SECRET_ROW } });
    for (const reader of ["text", "json", "arrayBuffer", "blob"] as const) {
      Object.defineProperty(response, reader, { value: async () => { bodyReads += 1; return SECRET_ROW; } });
    }
    return response;
  }) as typeof fetch;
  return { send, requests, bodyReads: () => bodyReads };
}

type Over = Partial<ProveDeps> & { findings?: StoredFinding[]; target?: LiveTarget; rows?: (sql: string) => unknown[]; publicKey?: string };

function fakes(over: Over = {}) {
  const saved: { findingId: string; draft: unknown }[] = [];
  const statuses: string[] = [];
  const live: string[] = [];
  const sqls: string[] = [];
  const api = dataApi();
  const target: LiveTarget = over.target ?? {
    mode: "sandbox",
    restUrl: "http://127.0.0.1:55421/rest/v1",
    publicKey: over.publicKey ?? KEY,
    runReadOnlySql: async (sql) => {
      sqls.push(sql);
      return (over.rows ?? openRows)(sql);
    },
  };
  const deps: ProveDeps = {
    resolveTarget: async () => target,
    listFindings: async () => over.findings ?? VIBE,
    saveProof: async (findingId, draft) => void saved.push({ findingId, draft }),
    setLiveStatus: async (status) => void statuses.push(status),
    isScanRunning: async () => false,
    saveLiveFinding: async (table) => {
      live.push(table);
      return `live-${table}`;
    },
    resolveSite: async () => null,
    scanSite: async () => ({ files: 0, bytes: 0, keys: [], complete: true }),
    send: api.send,
    now: () => 1000,
    ...over,
  };
  return { deps, saved, statuses, live, sqls, api };
}

const quietly = async (work: () => Promise<void>) => {
  const warn = mock.method(console, "warn", () => {});
  try {
    await work();
  } finally {
    warn.mock.restore();
  }
};

test("the Vibe Notes shape: seven proofs, all proven, live status 'ran'", async () => {
  const f = fakes();
  const result = await proveFindingsCore(f.deps);
  assert.equal(result.mode, "sandbox");
  assert.equal(result.checked, 7);
  assert.equal(result.proven, 7);
  assert.equal(result.notReproduced + result.inconclusive, 0);
  assert.equal(result.liveOnly, 0); // profiles is named by a finding
  assert.deepEqual(f.statuses, ["ran"]);
  assert.equal(f.saved.length, 7);
});

test("customer data in the responses never reaches a proof, the result or a log, and no body is read", async () => {
  const logs: string[] = [];
  const spies = (["warn", "info", "log", "error"] as const).map((name) => mock.method(console, name, (...args: unknown[]) => void logs.push(args.join(" "))));
  try {
    const f = fakes();
    const result = await proveFindingsCore(f.deps);
    const everything = JSON.stringify([f.saved, result, logs]);
    assert.ok(!everything.includes("FAKE_PRIVATE"));
    assert.ok(!everything.includes(KEY), "the key leaked");
    assert.equal(f.api.bodyReads(), 0, "a response body was read");
  } finally {
    for (const spy of spies) spy.mock.restore();
  }
});

test("only HEAD ever reaches the Data API, with the public key and count=exact, once per table", async () => {
  const f = fakes();
  await proveFindingsCore(f.deps);
  assert.ok(f.api.requests.length > 0);
  assert.deepEqual([...new Set(f.api.requests.map((r) => r.method))], ["HEAD"]);
  for (const request of f.api.requests) {
    assert.match(request.url, /^http:\/\/127\.0\.0\.1:55421\/rest\/v1\/[a-z_]+\?select=\*$/);
    assert.deepEqual(request.headers, { apikey: KEY, Prefer: "count=exact" });
  }
  assert.equal(new Set(f.api.requests.map((r) => r.url)).size, f.api.requests.length);
});

test("the SQL asks Postgres's catalog only, never a table of the founder's, and changes nothing", async () => {
  const f = fakes();
  await proveFindingsCore(f.deps);
  assert.equal(f.sqls.length, 4);
  for (const sql of f.sqls) {
    for (const match of sql.matchAll(/\b(?:from|join)\s+([a-z_][\w.]*)/gi)) assert.match(match[1] as string, /^pg_catalog\./, match[0]);
    // Words inside quotes (privilege names such as 'INSERT') are values, not statements.
    assert.ok(!/\b(insert|update|delete|alter|drop|create|grant|truncate)\b/i.test(sql.replace(/'[^']*'/g, "''")));
  }
});

test("a secret key is never sent: nothing is counted, the catalog proof stands", () =>
  quietly(async () => {
    const f = fakes({ publicKey: "sb_secret_your-key-here" });
    const result = await proveFindingsCore(f.deps);
    assert.equal(f.api.requests.length, 0);
    assert.equal(result.proven, 7);
  }));

test("target 'none': live status skipped, nothing read or saved", async () => {
  const f = fakes({ target: { mode: "none", reason: "Connect Supabase to run live checks." } });
  const result = await proveFindingsCore(f.deps);
  assert.deepEqual([result.mode, result.checked, result.message], ["none", 0, "Connect Supabase to run live checks."]);
  assert.deepEqual(f.statuses, ["skipped"]);
  assert.equal(f.saved.length + f.sqls.length + f.api.requests.length, 0);
});

test("401/403 from Supabase: live status failed, 'Reconnect Supabase to run live checks'", async () => {
  const atTarget = fakes({ resolveTarget: async () => { throw new LiveAuthError(); } });
  const first = await proveFindingsCore(atTarget.deps);
  assert.equal(first.message, "Reconnect Supabase to run live checks");
  assert.deepEqual(atTarget.statuses, ["failed"]);

  const atSql = fakes({ rows: () => { throw new LiveAuthError(); } });
  const second = await proveFindingsCore(atSql.deps);
  assert.equal(second.message, "Reconnect Supabase to run live checks");
  assert.deepEqual(atSql.statuses, ["failed"]);
  assert.equal(atSql.saved.length, 0);
});

test("one query fails: its checks are inconclusive, the others keep going", () =>
  quietly(async () => {
    const f = fakes({ rows: (sql) => { if (sql.includes("pg_proc")) throw new Error("boom"); return openRows(sql); } });
    const result = await proveFindingsCore(f.deps);
    assert.equal(result.inconclusive, 2);
    assert.equal(result.proven, 5);
    assert.deepEqual(f.statuses, ["ran"]);
  }));

test("every query fails: live status failed, nothing saved", () =>
  quietly(async () => {
    const f = fakes({ rows: () => { throw new Error("down"); } });
    const result = await proveFindingsCore(f.deps);
    assert.deepEqual(f.statuses, ["failed"]);
    assert.equal(result.checked, 0);
  }));

test("dismissed and fixed findings are left alone; findingIds narrows the run", async () => {
  const findings = [finding("a", "rls.disabled", "profiles", { status: "dismissed" }), finding("b", "rls.policy_always_true", "notes", { status: "fixed" }), finding("c", "perf.missing_fk_index", "notes.author_id")];
  assert.equal((await proveFindingsCore(fakes({ findings }).deps)).checked, 1);
  const result = await proveFindingsCore(fakes().deps, { findingIds: ["f2"] });
  assert.equal(result.checked, 1);
  assert.equal(result.liveOnly, 0);
});

test("live-only: counted without a running scan, saved (and proven) with one", async () => {
  const findings = VIBE.filter((x) => x.id !== "f1"); // no code finding names profiles
  const counted = fakes({ findings });
  const first = await proveFindingsCore(counted.deps);
  assert.equal(first.liveOnly, 1);
  assert.deepEqual(counted.live, []);

  const running = fakes({ findings, isScanRunning: async () => true });
  const second = await proveFindingsCore(running.deps);
  assert.deepEqual(running.live, ["profiles"]);
  assert.equal(second.liveOnly, 1);
  assert.ok(second.rows.some((row) => row.symbol === "profiles" && row.checkId === "rls_off" && row.result === "proven"));
});

test("live-only: a known live finding is marked seen again but proven only once; a dismissed one is left alone", async () => {
  const known = fakes({ findings: [finding("L", "rls.disabled", "profiles", { detector: "live" })], isScanRunning: async () => true });
  const result = await proveFindingsCore(known.deps);
  assert.deepEqual(known.live, ["profiles"]);
  assert.equal(result.checked, 1);

  const dismissed = fakes({ findings: [finding("L", "rls.disabled", "profiles", { detector: "live", status: "dismissed" })], isScanRunning: async () => true });
  await proveFindingsCore(dismissed.deps);
  assert.deepEqual(dismissed.live, []);
});

test("the request limit: counts beyond it are left out, the run still finishes", () =>
  quietly(async () => {
    const f = fakes({ budget: createBudget({ maxRequests: 5 }) }); // 4 catalog queries + 1 count
    const result = await proveFindingsCore(f.deps);
    assert.equal(f.api.requests.length, 1);
    assert.equal(result.proven, 7);
  }));

test("a proof that cannot be saved does not stop the others", () =>
  quietly(async () => {
    const saved: string[] = [];
    const f = fakes({ saveProof: async (id) => { if (id === "f2") throw new Error("db"); saved.push(id); } });
    const result = await proveFindingsCore(f.deps);
    assert.equal(result.checked, 6);
    assert.equal(saved.length, 6);
  }));

test("the live finding row: no file, detector live, a fingerprint made from the table", () => {
  const row = liveFindingRow("made_by_hand");
  assert.equal(row.detector, "live");
  assert.equal(row.file_path, null);
  assert.equal(row.symbol, "made_by_hand");
  assert.match(row.fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(row.fingerprint, liveFindingRow("made_by_hand").fingerprint);
  assert.notEqual(row.fingerprint, liveFindingRow("other").fingerprint);
});

test("a table whose code finding is 'fixed' but still open in the live database shows up again", async () => {
  const f = fakes({ findings: [finding("f1", "rls.disabled", "profiles", { status: "fixed" })], isScanRunning: async () => true });
  const result = await proveFindingsCore(f.deps);
  assert.equal(result.liveOnly, 1);
  assert.deepEqual(f.live, ["profiles"]);
});

test("a result cut short by the row limit is unknown, never 'not there'", () =>
  quietly(async () => {
    const many = Array.from({ length: 1001 }, (_, i) => ({ table_name: `t${i}`, rls_enabled: true, anon_has_access: true }));
    const f = fakes({ findings: [finding("x", "rls.disabled", "zzz")], rows: (sql) => (sql.includes("pg_class") && sql.includes("relrowsecurity") ? many : openRows(sql)) });
    const result = await proveFindingsCore(f.deps);
    assert.equal(result.rows[0]?.result, "inconclusive");
  }));

test("more than 40 tables: the result says how many were not looked at", async () => {
  const many = Array.from({ length: 45 }, (_, i) => ({ table_name: `t${String(i).padStart(2, "0")}`, rls_enabled: true, anon_has_access: true }));
  const f = fakes({ findings: [], rows: (sql) => (sql.includes("relrowsecurity") ? many : openRows(sql)) });
  assert.match((await proveFindingsCore(f.deps)).message ?? "", /45 tables.*5 were not looked at/);
});

// ───────── the website part ─────────

const siteFinding = finding("s1", "secrets.service_key_client", "SUPABASE_SERVICE_ROLE_KEY");
const leak = { files: 3, bytes: 10, complete: true, keys: [{ path: "/assets/chunks/notes-7c1e.js", kind: "jwt" as const, role: "service_role" as const, preview: "eyJhbGciOiJI…" }] };

test("website findings: scanned once, proven, even when no database is connected", async () => {
  let scans = 0;
  const f = fakes({
    findings: [siteFinding, finding("s2", "secrets.public_prefix", "NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY")],
    target: { mode: "none", reason: "Connect Supabase to run live checks." },
    resolveSite: async () => ({ url: "https://vibe.example.com" }),
    scanSite: async () => {
      scans += 1;
      return leak;
    },
  });
  const result = await proveFindingsCore(f.deps);
  assert.equal(scans, 1);
  assert.equal(result.proven, 2);
  assert.equal(result.mode, "none");
  assert.deepEqual(f.statuses, ["ran"]);
});

test("website findings on an unverified site: nothing is scanned or saved, and it says why", async () => {
  let scans = 0;
  const f = fakes({ findings: [siteFinding], target: { mode: "none", reason: "Connect Supabase to run live checks." }, scanSite: async () => { scans += 1; return leak; } });
  const result = await proveFindingsCore(f.deps);
  assert.equal(scans + f.saved.length, 0);
  assert.match(result.message ?? "", /Verify your site to run this check/);
  assert.deepEqual(f.statuses, ["skipped"]);
});

test("a site that is down: inconclusive; the database part is not affected", () =>
  quietly(async () => {
    const f = fakes({ findings: [...VIBE, siteFinding], resolveSite: async () => ({ url: "https://vibe.example.com" }), scanSite: async () => { throw new Error("down"); } });
    const result = await proveFindingsCore(f.deps);
    assert.equal(result.proven, 7);
    assert.equal(result.inconclusive, 1);
    assert.ok(result.rows.some((row) => row.summary === "We couldn't load your site."));
    assert.deepEqual(f.statuses, ["ran"]);
  }));

test("no site findings: the site is never looked up", async () => {
  let looked = 0;
  await proveFindingsCore(fakes({ resolveSite: async () => { looked += 1; return null; } }).deps);
  assert.equal(looked, 0);
});

test("website checks switched off: nothing is scanned, and it says why", async () => {
  let scans = 0;
  const f = fakes({ findings: [siteFinding], resolveSite: async () => ({ reason: "Live checks are switched off for this app." }), scanSite: async () => { scans += 1; return leak; } });
  const result = await proveFindingsCore(f.deps);
  assert.equal(scans, 0);
  assert.match(result.message ?? "", /switched off/);
});

// ───────────── the time limit (Prompt 4) ─────────────

test("time up part-way: what was saved stays, nothing more is written, status 'ran' with the reason", async () => {
  let clock = 0;
  const f = fakes({ now: () => clock });
  const save = f.deps.saveProof;
  f.deps.saveProof = async (findingId, draft) => {
    await save(findingId, draft);
    if (f.saved.length === 2) clock = 60_000; // the second save used up the time
  };
  const result = await proveFindingsCore(f.deps, { timeMs: 60_000 });
  assert.equal(f.saved.length, 2);
  assert.equal(result.checked, 2);
  assert.match(result.message ?? "", /ran out of time/);
  assert.deepEqual(f.statuses, ["ran"]);
});

test("a request that never comes back: the run ends at the limit, status 'failed', and a late answer writes nothing", async () => {
  let release: (target: LiveTarget) => void = () => {};
  const f = fakes({ now: () => Date.now() });
  const target = await f.deps.resolveTarget(undefined as never);
  f.deps.resolveTarget = () => new Promise<LiveTarget>((resolve) => (release = resolve));
  const result = await proveFindingsCore(f.deps, { timeMs: 30 });
  assert.deepEqual(f.statuses, ["failed"]);
  assert.match(result.message ?? "", /ran out of time/);
  release(target);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(f.saved.length, 0);
  assert.deepEqual(f.statuses, ["failed"]);
});

test("the website scan gets only the time that is left", async () => {
  const given: (number | undefined)[] = [];
  const f = fakes({
    findings: [siteFinding],
    target: { mode: "none", reason: "Connect Supabase to run live checks." },
    resolveSite: async () => ({ url: "https://vibe.example.com" }),
    scanSite: async (_site, timeLeftMs) => {
      given.push(timeLeftMs);
      return leak;
    },
  });
  await proveFindingsCore(f.deps, { timeMs: 5_000 });
  await proveFindingsCore(f.deps);
  assert.deepEqual(given, [5_000, undefined]);
});

test("the live status comes with its reason and how long it took", async () => {
  const seen: unknown[] = [];
  const f = fakes({ target: { mode: "none", reason: "Add your project's public key to run live checks." }, findings: [], setLiveStatus: async (...args) => void seen.push(args) });
  await proveFindingsCore(f.deps);
  assert.deepEqual(seen, [["skipped", "Add your project's public key to run live checks.", 0]]);
});

test("the site is down and there is no database: the reason names the site", () =>
  quietly(async () => {
    const f = fakes({ findings: [siteFinding], target: { mode: "none", reason: "Add your public key." }, resolveSite: async () => ({ url: "https://vibe.example.com" }), scanSite: async () => { throw new Error("down"); } });
    const result = await proveFindingsCore(f.deps);
    assert.match(result.message ?? "", /couldn't load your site/);
    assert.deepEqual(f.statuses, ["failed"]);
  }));

test("re-checking a website finding never touches the database", async () => {
  const f = fakes({ findings: [...VIBE, siteFinding], resolveSite: async () => ({ url: "https://vibe.example.com" }), scanSite: async () => leak });
  let resolved = 0;
  const resolveTarget = f.deps.resolveTarget;
  f.deps.resolveTarget = async (budget) => {
    resolved += 1;
    return resolveTarget(budget);
  };
  const result = await proveFindingsCore(f.deps, { findingIds: [siteFinding.id] });
  assert.equal(resolved + f.sqls.length + f.api.requests.length, 0);
  assert.equal(result.proven, 1);
  assert.equal(result.message, undefined);
});

test("nothing could be saved: 'failed' with the reason, never 'ran'", () =>
  quietly(async () => {
    const f = fakes({ saveProof: async () => Promise.reject(new Error("db down")) });
    const result = await proveFindingsCore(f.deps);
    assert.equal(result.checked, 0);
    assert.deepEqual(f.statuses, ["failed"]);
    assert.match(result.message ?? "", /couldn't be saved/);
  }));

test("a save that is under way when the time ends is counted", async () => {
  const f = fakes({ now: () => Date.now() });
  const save = f.deps.saveProof;
  f.deps.saveProof = async (findingId, draft) => {
    await new Promise((resolve) => setTimeout(resolve, 80));
    await save(findingId, draft);
  };
  const result = await proveFindingsCore(f.deps, { timeMs: 30 });
  assert.equal(f.saved.length, 1);
  assert.equal(result.checked, 1);
  assert.deepEqual(f.statuses, ["ran"]);
});
