import assert from "node:assert/strict";
import { test } from "node:test";
import { recheckCore, type RecheckDeps } from "./recheck-core.ts";

function fakes(over: Partial<RecheckDeps> = {}) {
  const calls: string[] = [];
  const deps: RecheckDeps = {
    loadFinding: async () => ({ appId: "app", ruleId: "rls.disabled", symbol: "profiles", status: "open" }),
    isLiveOn: async () => true,
    allow: async () => {
      calls.push("allow");
      return true;
    },
    prove: async (appId) => {
      calls.push(`prove:${appId}`);
      return { rows: [{ summary: "Row level security is switched on for profiles in your live database." }] };
    },
    ...over,
  };
  return { deps, calls };
}

test("an open finding with a live check: proven once, and the answer says what was seen", async () => {
  const f = fakes();
  const { result, checked } = await recheckCore(f.deps);
  assert.deepEqual(result, { ok: true, message: "Checked just now: Row level security is switched on for profiles in your live database." });
  assert.deepEqual(checked, { appId: "app", ruleId: "rls.disabled" });
  assert.deepEqual(f.calls, ["allow", "prove:app"]);
});

test("refused before anything is spent: not this workspace's, dismissed, fixed, no check, switch off", async () => {
  const refusals: [Partial<RecheckDeps>, RegExp][] = [
    [{ loadFinding: async () => null }, /couldn't find/],
    [{ loadFinding: async () => ({ appId: "app", ruleId: "rls.disabled", symbol: "profiles", status: "dismissed" }) }, /already changed/],
    [{ loadFinding: async () => ({ appId: "app", ruleId: "rls.disabled", symbol: "profiles", status: "fixed" }) }, /already changed/],
    [{ loadFinding: async () => ({ appId: "app", ruleId: "webhook.no_signature", symbol: "profiles", status: "open" }) }, /no live check/],
    [{ loadFinding: async () => ({ appId: "app", ruleId: "rls.disabled", symbol: null, status: "open" }) }, /no live check/],
    [{ isLiveOn: async () => false }, /Switch live checks on/],
  ];
  for (const [over, expected] of refusals) {
    const f = fakes(over);
    const { result, checked } = await recheckCore(f.deps);
    assert.equal(result.ok, false);
    assert.match(result.message, expected);
    assert.equal(checked, null);
    assert.deepEqual(f.calls, []);
  }
});

test("a second call within the minute: 'Try again in a minute', nothing is checked", async () => {
  const f = fakes({ allow: async () => false });
  const { result } = await recheckCore(f.deps);
  assert.deepEqual(result, { ok: false, message: "Try again in a minute" });
  assert.deepEqual(f.calls, []);
});

test("nothing could be checked: the reason is shown", async () => {
  const f = fakes({ prove: async () => ({ rows: [], message: "Add your project's public key to run live checks." }) });
  const { result } = await recheckCore(f.deps);
  assert.deepEqual(result, { ok: false, message: "Add your project's public key to run live checks." });
});
