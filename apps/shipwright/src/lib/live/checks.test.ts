import assert from "node:assert/strict";
import { test } from "node:test";
import { CHECKS, bareName, type CheckTarget, type ProofDraft } from "./checks.ts";
import { brokenCatalog, fixedCatalog, openCatalog, nobody, stranger } from "./test-helpers.ts";
import type { Catalog } from "./types.ts";

const run = async (ruleId: string, symbol: string | null, catalog: Catalog, target: CheckTarget = stranger(3)): Promise<ProofDraft | null> => {
  const check = CHECKS[ruleId];
  assert.ok(check, ruleId);
  return check({ ruleId, symbol }, catalog, target);
};

// rule id, symbol, check id
const RULES: [string, string, string][] = [
  ["rls.disabled", "profiles", "rls_off"],
  ["rls.policy_always_true", "notes", "policy_true"],
  ["rls.user_metadata_in_policy", "team_settings", "user_metadata"],
  ["rls.definer_no_search_path", "make_me_admin", "definer_path"],
  ["rls.privilege_escalation", "make_me_admin", "anon_execute"],
  ["perf.missing_fk_index", "notes.author_id", "fk_index"],
];

test("checks: the six database rules and the two website rules", () => {
  assert.deepEqual(Object.keys(CHECKS).sort(), [...RULES.map(([id]) => id), "secrets.public_prefix", "secrets.service_key_client"].sort());
});

for (const [ruleId, symbol, checkId] of RULES) {
  test(`${ruleId}: proven when the live database has the problem`, async () => {
    const draft = await run(ruleId, symbol, openCatalog());
    assert.equal(draft?.result, "proven");
    assert.equal(draft?.checkId, checkId);
    assert.equal(draft?.kind, "sql_probe");
    assert.ok((draft?.summary.length ?? 0) > 20);
  });

  test(`${ruleId}: not_reproduced when the live database is fixed`, async () => {
    const draft = await run(ruleId, symbol, fixedCatalog());
    assert.equal(draft?.result, "not_reproduced", draft?.summary ?? "");
  });

  test(`${ruleId}: inconclusive when the catalog could not be read`, async () => {
    const draft = await run(ruleId, symbol, brokenCatalog());
    assert.equal(draft?.result, "inconclusive");
  });

  test(`${ruleId}: nothing to check without a name`, async () => {
    assert.equal(await run(ruleId, null, openCatalog()), null);
  });
}

test("check ids are accepted by the database (lower case and underscores, 3 to 40)", () => {
  for (const [, , checkId] of RULES) assert.match(checkId, /^[a-z][a-z_]{2,39}$/);
  assert.match("check_error", /^[a-z][a-z_]{2,39}$/);
});

test("a missing table, function or column is not_reproduced", async () => {
  assert.equal((await run("rls.disabled", "gone", openCatalog()))?.result, "not_reproduced");
  assert.equal((await run("rls.definer_no_search_path", "gone", openCatalog()))?.result, "not_reproduced");
  assert.equal((await run("perf.missing_fk_index", "notes.gone", openCatalog()))?.result, "not_reproduced");
});

test("privilege escalation about something that is not a function stays inconclusive (never a false all-clear)", async () => {
  assert.equal((await run("rls.privilege_escalation", "profiles", openCatalog()))?.result, "inconclusive");
});

test("the stranger count goes into the sentence and the data", async () => {
  const draft = await run("rls.disabled", "profiles", openCatalog(), stranger(3));
  assert.equal(draft?.summary, "A stranger with your public key can count 3 rows of profiles.");
  assert.deepEqual(draft?.data, { table: "profiles", rlsEnabled: false, anonHasAccess: true, httpStatus: 200, strangerCount: 3 });
  assert.match((await run("rls.disabled", "profiles", openCatalog(), stranger(1)))?.summary ?? "", /count 1 row of/);
});

test("a count that fails or is refused never turns 'proven' into something else", async () => {
  for (const target of [nobody(), stranger(0), { isInspected: () => true, countAsStranger: async () => ({ httpStatus: 401, count: null }) }]) {
    const draft = await run("rls.disabled", "profiles", openCatalog(), target);
    assert.equal(draft?.result, "proven");
    assert.ok(!/can count/.test(draft?.summary ?? ""));
  }
});

test("a table beyond the per-run limit is inconclusive and is not counted", async () => {
  let counted = 0;
  const target: CheckTarget = { isInspected: () => false, countAsStranger: async () => { counted += 1; return { httpStatus: 200, count: 9 }; } };
  assert.equal((await run("rls.disabled", "profiles", openCatalog(), target))?.result, "inconclusive");
  assert.equal(counted, 0);
});

test("names: public. and quotes are ignored", () => {
  assert.equal(bareName("public.profiles"), "profiles");
  assert.equal(bareName('"profiles"'), "profiles");
});

// ───────── cases found in review: none of these may tell a founder something false ─────────

const aiRun = (ruleId: string, symbol: string, catalog: Catalog) => (CHECKS[ruleId] as NonNullable<(typeof CHECKS)[string]>)({ ruleId, symbol, detector: "agent" }, catalog, stranger(3));

test("an AI finding labelled with a code chunk is never called 'not there' (no false all-clear)", async () => {
  for (const [ruleId] of RULES) {
    for (const label of ["create table public.profiles", "POST", "alter table public.notes enable row level security"]) {
      const draft = await aiRun(ruleId, label, openCatalog());
      assert.equal(draft?.result, "inconclusive", `${ruleId} / ${label}: ${draft?.summary}`);
    }
  }
});

test("another schema is unknown, not missing", async () => {
  assert.equal((await run("rls.disabled", "storage.objects", openCatalog()))?.result, "inconclusive");
  assert.equal((await run("rls.definer_no_search_path", "private.helper", openCatalog()))?.result, "inconclusive");
});

test("raw_user_meta_data counts as user metadata too", async () => {
  const catalog = openCatalog();
  catalog.policies = [{ table: "team_settings", name: "p", command: "ALL", qual: "((SELECT u.raw_user_meta_data FROM auth.users u) ->> 'role') = 'admin'", withCheck: null, permissive: true, roles: ["authenticated"] }];
  assert.equal((await run("rls.user_metadata_in_policy", "team_settings", catalog))?.result, "proven");
});

test("a 'true' policy for service_role only, or a restrictive one, lets nobody extra in", async () => {
  for (const over of [{ roles: ["service_role"], permissive: true }, { roles: ["public"], permissive: false }]) {
    const catalog = openCatalog();
    catalog.policies = [{ table: "notes", name: "p", command: "ALL", qual: "true", withCheck: null, ...over }];
    assert.equal((await run("rls.policy_always_true", "notes", catalog))?.result, "not_reproduced");
  }
});

test("a 'true' policy for signed-in people says so, and is not counted with the public key", async () => {
  const catalog = openCatalog();
  catalog.policies = [{ table: "notes", name: "p", command: "SELECT", qual: "true", withCheck: null, permissive: true, roles: ["authenticated"] }];
  let counted = 0;
  const draft = await run("rls.policy_always_true", "notes", catalog, { isInspected: () => true, countAsStranger: async () => { counted += 1; return { httpStatus: 200, count: 4 }; } });
  assert.equal(draft?.result, "proven");
  assert.match(draft?.summary ?? "", /every signed-in person/);
  assert.equal(counted, 0);
});

test("with RLS off, a policy check never says the problem is gone", async () => {
  assert.equal((await run("rls.policy_always_true", "profiles", openCatalog()))?.result, "inconclusive");
  assert.equal((await run("rls.user_metadata_in_policy", "profiles", openCatalog()))?.result, "inconclusive");
});

test("RLS off but no permission for the public key: still proven, worded honestly", async () => {
  const catalog = openCatalog();
  catalog.tables = [{ name: "profiles", rlsEnabled: false, anonHasAccess: false }];
  const draft = await run("rls.disabled", "profiles", catalog, { isInspected: () => true, countAsStranger: async () => ({ httpStatus: 401, count: null }) });
  assert.equal(draft?.result, "proven");
  assert.match(draft?.summary ?? "", /no permission on it right now/);
});

test("functions anon can't really call: trigger, other schema, signed-in only", async () => {
  const withFn = (over: object) => {
    const catalog = openCatalog();
    catalog.functions = [{ schema: "public", name: "f", securityDefiner: true, hasSearchPath: true, anonCanExecute: true, signedInCanExecute: true, isTrigger: false, ...over }];
    return catalog;
  };
  assert.equal((await run("rls.privilege_escalation", "f", withFn({ isTrigger: true })))?.result, "not_reproduced");
  assert.equal((await run("rls.privilege_escalation", "f", withFn({ schema: "private" })))?.result, "inconclusive");
  assert.equal((await run("rls.privilege_escalation", "f", withFn({ anonCanExecute: false })))?.result, "inconclusive");
  assert.equal((await run("rls.privilege_escalation", "f", withFn({ anonCanExecute: false, signedInCanExecute: false })))?.result, "not_reproduced");
});
