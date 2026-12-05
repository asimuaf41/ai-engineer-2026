import assert from "node:assert/strict";
import { test } from "node:test";
import { countAsStranger, countFromContentRange } from "./anon-count.ts";
import { createBudget } from "./limits.ts";
import { isPublicKey } from "./public-key.ts";
import { runHostedReadOnlySql } from "./sql-hosted.ts";
import { resolveLiveTargetCore, type LiveApp, type TargetDeps } from "./target-core.ts";
import { LiveAuthError, LiveLimitError } from "./types.ts";

const REF = "abcdefghijklmnopqrst";
const KEY = "sb_publishable_your-key-here";
const SECRET = "sb_secret_your-key-here";
const jwt = (payload: object) => ["eyJhbGciOiJub25lIn0", Buffer.from(JSON.stringify(payload)).toString("base64url"), "sig"].join(".");
const app = (over: Partial<LiveApp> = {}): LiveApp => ({ id: "app-1", orgId: "org-1", supabaseProjectRef: REF, publishableKey: KEY, liveChecksEnabled: true, ...over });

function deps(over: Partial<TargetDeps> = {}) {
  const calls: string[] = [];
  const value: TargetDeps = {
    sandbox: { isProduction: false },
    findSupabaseConnection: async () => ({ id: "c", orgId: "org-1", externalId: "acme-org", status: "active" }),
    getProject: async (_c, ref) => {
      calls.push(`project ${ref}`);
      return { organizationSlug: "acme-org" };
    },
    hostedSql: () => async () => [],
    sandboxSql: () => {
      calls.push("sandbox sql");
      return { run: async () => [], close: async () => {} };
    },
    ...over,
  };
  return { value, calls };
}
const resolve = (a: LiveApp, d: TargetDeps) => resolveLiveTargetCore(a, d, createBudget());
const failing = (shape: object) => deps({ getProject: async () => { throw Object.assign(new Error("x"), shape); } }).value;

test("hosted: a project of the connected organization gives a target on that project", async () => {
  const target = await resolve(app(), deps().value);
  assert.equal(target.mode, "hosted");
  assert.equal(target.mode === "hosted" ? target.restUrl : "", `https://${REF}.supabase.co/rest/v1`);
});

test("hosted ownership: another organization, an unknown project or no active connection give 'none'", async () => {
  const other = await resolve(app(), deps({ getProject: async () => ({ organizationSlug: "someone-else" }) }).value);
  assert.equal(other.mode, "none");
  assert.match(other.mode === "none" ? other.reason : "", /different organization/);
  assert.equal((await resolve(app(), failing({ status: 404 }))).mode, "none");
  for (const connection of [null, { id: "c", orgId: "org-1", externalId: "acme-org", status: "error" }]) {
    const d = deps({ findSupabaseConnection: async () => connection });
    assert.equal((await resolve(app(), d.value)).mode, "none");
    assert.deepEqual(d.calls, [], "Supabase must not be asked without an active connection");
  }
});

test("hosted: switch off, no key, a secret key or a bad ref give 'none' without calling Supabase", async () => {
  for (const over of [{ liveChecksEnabled: false }, { publishableKey: null }, { publishableKey: SECRET }, { supabaseProjectRef: "evil.example.com" }, { supabaseProjectRef: null }]) {
    const d = deps();
    assert.equal((await resolve(app(over), d.value)).mode, "none", JSON.stringify(Object.keys(over)));
    assert.deepEqual(d.calls, []);
  }
});

test("hosted: 401, 403 or a lost token mean 'reconnect'; other errors go up", async () => {
  for (const shape of [{ status: 401 }, { status: 403 }, { name: "NeedsReconnectError" }]) await assert.rejects(resolve(app(), failing(shape)), LiveAuthError);
  await assert.rejects(resolve(app(), failing({ status: 500 })), /x/);
});

const sandbox = { isProduction: false, appId: "app-1", supabaseUrl: "http://127.0.0.1:55421", dbUrl: "postgresql://127.0.0.1:55422/postgres" };

test("sandbox: only for the one app, only outside production, only on this computer", async () => {
  const yes = await resolve(app(), deps({ sandbox }).value);
  assert.equal(yes.mode, "sandbox");
  assert.equal(yes.mode === "sandbox" ? yes.restUrl : "", "http://127.0.0.1:55421/rest/v1");
  // In production the sandbox settings are ignored: it behaves like a hosted app.
  const production = deps({ sandbox: { ...sandbox, isProduction: true } });
  assert.equal((await resolve(app(), production.value)).mode, "hosted");
  assert.ok(!production.calls.includes("sandbox sql"));
  // Another app never gets the sandbox.
  assert.equal((await resolve(app({ id: "app-2" }), deps({ sandbox }).value)).mode, "hosted");
  for (const bad of [{ supabaseUrl: "https://evil.example.com" }, { dbUrl: "postgresql://db.example.com:5432/postgres" }, { dbUrl: undefined }]) {
    const d = deps({ sandbox: { ...sandbox, ...bad } });
    assert.equal((await resolve(app(), d.value)).mode, "none", JSON.stringify(bad));
    assert.deepEqual(d.calls, []);
  }
});

test("public key: publishable and anon JWT only", () => {
  assert.equal(isPublicKey(KEY), true);
  assert.equal(isPublicKey(jwt({ role: "anon" })), true);
  for (const bad of [SECRET, ` ${KEY}`, `"${KEY}"`, "sbp_your-key-here", jwt({ role: "service_role" }), jwt({}), "a.b.c", ""]) assert.equal(isPublicKey(bad), false);
});

test("count: only the number after the slash in Content-Range", () => {
  assert.equal(countFromContentRange("*/3"), 3);
  assert.equal(countFromContentRange("0-24/1200"), 1200);
  assert.equal(countFromContentRange("*/0"), 0);
  for (const bad of ["*/*", "0-2", "", null]) assert.equal(countFromContentRange(bad), null);
});

test("count: refused gives the status and no number; the table name is encoded; a secret key throws", async () => {
  let url = "";
  const send = (async (input: string, init?: RequestInit) => {
    url = String(input);
    assert.equal(init?.method, "HEAD");
    assert.equal(init?.redirect, "error");
    return new Response(null, { status: 401, headers: { "content-range": "*/99" } });
  }) as typeof fetch;
  assert.deepEqual(await countAsStranger({ restUrl: "http://127.0.0.1:1/rest/v1", publicKey: KEY }, "a b/../c?x", { send }), { httpStatus: 401, count: null });
  assert.equal(url, "http://127.0.0.1:1/rest/v1/a%20b%2F..%2Fc%3Fx?select=*");
  await assert.rejects(countAsStranger({ restUrl: "http://127.0.0.1:1/rest/v1", publicKey: SECRET }, "t", { send }), /public/);
});

test("hosted SQL: one POST to the read-only endpoint only; 401 means reconnect; errors carry no body", async () => {
  const seen: { url: string; method: string | undefined }[] = [];
  const ok = (async (url: string, init?: RequestInit) => {
    seen.push({ url: String(url), method: init?.method });
    assert.deepEqual(JSON.parse(String(init?.body)), { query: "select 1" });
    return Response.json([{ a: 1 }], { status: 201 });
  }) as typeof fetch;
  const run = (send: typeof fetch, ref = REF) => runHostedReadOnlySql({ ref, accessToken: "t", sql: "select 1", send });
  assert.deepEqual(await run(ok), [{ a: 1 }]);
  assert.deepEqual(seen, [{ url: `https://api.supabase.com/v1/projects/${REF}/database/query/read-only`, method: "POST" }]);
  await assert.rejects(run((async () => new Response("detail from the server", { status: 403 })) as typeof fetch), LiveAuthError);
  await assert.rejects(run((async () => new Response("detail from the server", { status: 500 })) as typeof fetch), (error: Error) => !error.message.includes("detail"));
  await assert.rejects(run(ok, "../x"), /reference/);
});

test("budget: 60 requests, then none; no request after 45 seconds", () => {
  const budget = createBudget();
  for (let i = 0; i < 60; i += 1) budget.take();
  assert.throws(() => budget.take(), LiveLimitError);
  let now = 0;
  const timed = createBudget({ now: () => now });
  timed.take();
  now = 45_000;
  assert.throws(() => timed.take(), /time/);
});

test("sandbox: a database address that overrides its host in the query is refused", async () => {
  const d = deps({ sandbox: { ...sandbox, dbUrl: "postgresql://127.0.0.1:55422/postgres?host=db.example.com" } });
  assert.equal((await resolve(app(), d.value)).mode, "none");
  assert.deepEqual(d.calls, []);
});
