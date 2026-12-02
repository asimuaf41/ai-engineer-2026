import assert from "node:assert/strict";
import { test } from "node:test";
import { githubAuthorizeUrl, githubInstallUrl } from "./links.ts";

test("authorize address: fixed host, the client id and the state are both in it", () => {
  assert.equal(githubAuthorizeUrl("Iv23liAbC123", "n0nce_x"), "https://github.com/login/oauth/authorize?client_id=Iv23liAbC123&state=n0nce_x");
});

test("authorize address: a state with odd characters is encoded, so it cannot add parameters or change the host", () => {
  const url = githubAuthorizeUrl("Iv23liAbC123", "a&redirect_uri=https://evil.example#x");
  assert.ok(url?.startsWith("https://github.com/login/oauth/authorize?client_id=Iv23liAbC123&state="));
  assert.equal(new URL(url ?? "").hostname, "github.com");
  assert.equal(new URL(url ?? "").searchParams.get("redirect_uri"), null);
});

test("authorize address: a client id that is not a plain id gives null", () => {
  for (const bad of ["", "ab", "x y z w v", "id/../../evil", "id?x=1", "a".repeat(101)]) assert.equal(githubAuthorizeUrl(bad, "s"), null, bad);
});

test("install address: fixed host and the app name, with the state encoded", () => {
  assert.equal(githubInstallUrl("shipwright-dev", "n0nce"), "https://github.com/apps/shipwright-dev/installations/new?state=n0nce");
  assert.equal(new URL(githubInstallUrl("shipwright-dev", "a b&c") ?? "").searchParams.get("state"), "a b&c");
});

test("install address: an app name that could change the address gives null", () => {
  for (const bad of ["", "-start", "a/b", "a?b", "a#b", "../x", "evil.com/apps/x", "a".repeat(100)]) assert.equal(githubInstallUrl(bad, "s"), null, bad);
});
