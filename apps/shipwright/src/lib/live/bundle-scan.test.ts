import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { findKeys, scanBundle } from "./bundle-scan.ts";
import { CHECKS, type CheckTarget, type SiteScan } from "./checks.ts";
import { SECRET_KEY_MESSAGE, checkKeyInput } from "./key-input.ts";
import { SafeFetchError } from "./safe-fetch.ts";
import { checkSiteUrl } from "./site-url.ts";
import { brokenCatalog } from "./test-helpers.ts";
import { VERIFY_PATH, verifyLine, verifySiteCore, type VerifyDeps } from "./verify-core.ts";

// Fake JWTs are built at run time (signed with junk: they work nowhere).
const jwt = (role: string) => ["eyJhbGciOiJIUzI1NiJ9", Buffer.from(JSON.stringify({ role })).toString("base64url"), "bm90LWEtc2lnbmF0dXJl"].join(".");
const SERVICE = jwt("service_role");
const ANON = jwt("anon");
const SITE = "https://vibe.example.com";

function site(files: Record<string, string | number>) {
  const asked: string[] = [];
  const get = async (url: string) => {
    asked.push(url);
    const body = files[new URL(url).pathname];
    if (body === undefined) throw new SafeFetchError("status", 404);
    if (typeof body === "number") throw new SafeFetchError("status", body);
    return { text: body, url };
  };
  return { get, asked };
}

const VIBE = {
  "/": '<!doctype html><script type="module" src="/assets/main.js"></script><script src="https://cdn.example.org/lib.js"></script>',
  "/assets/main.js": `const anon = "${ANON}"; button.onclick = () => import("./chunks/notes-7c1e.js"); const label = "not-a-file.js";`,
  "/assets/chunks/notes-7c1e.js": `export const admin = "${SERVICE}"; export const again = "${SERVICE}";`,
};

test("finds a service_role key in a lazy chunk, ignores the anon key, and never returns the full key", async () => {
  const fake = site(VIBE);
  const result = await scanBundle(SITE, { get: fake.get });
  assert.deepEqual(result.keys, [{ path: "/assets/chunks/notes-7c1e.js", kind: "jwt", role: "service_role", preview: `${SERVICE.slice(0, 12)}…` }]);
  assert.equal(result.files, 3);
  assert.equal(result.complete, true);
  assert.ok(!JSON.stringify(result).includes(SERVICE));
  assert.ok(fake.asked.every((url) => url.startsWith(SITE)), "only the same origin is fetched");
});

test("an sb_secret_ key is reported, a publishable key is not; inline scripts count; query strings are dropped from paths", async () => {
  const result = await scanBundle(`${SITE}/?ref=abc`, { get: site({ "/": `<script>const a="sb_publishable_your-key-here"; const b="sb_secret_your-key-here";</script>` }).get });
  assert.deepEqual(result.keys, [{ path: "/", kind: "sb_secret", role: "sb_secret", preview: "sb_secret_yo…" }]);
});

test("a quoted word that is not a file (404) is fine; a script the page names that won't load makes the scan incomplete", async () => {
  assert.equal((await scanBundle(SITE, { get: site(VIBE).get })).complete, true);
  assert.equal((await scanBundle(SITE, { get: site({ "/": '<script src="/gone.js"></script>' }).get })).complete, false);
  assert.equal((await scanBundle(SITE, { get: site({ ...VIBE, "/assets/chunks/notes-7c1e.js": 500 }).get })).complete, false);
});

test("Next.js style references (static/chunks/…) are found under /_next/", async () => {
  const result = await scanBundle(SITE, {
    get: site({ "/": '<script src="/_next/static/chunks/main.js"></script>', "/_next/static/chunks/main.js": 'x("static/chunks/lazy.js")', "/_next/static/chunks/lazy.js": `k="${SERVICE}"` }).get,
  });
  assert.equal(result.keys[0]?.path, "/_next/static/chunks/lazy.js");
});

test("limits: depth 3, the file count and the total size stop the crawl and say it is incomplete", async () => {
  const deep = { "/": '<script src="/1.js"></script>', "/1.js": '"./2.js"', "/2.js": '"./3.js"', "/3.js": '"./4.js"', "/4.js": `"${SERVICE}"` };
  const result = await scanBundle(SITE, { get: site(deep).get });
  assert.deepEqual([result.files, result.keys.length, result.complete], [4, 0, false]);
  assert.equal((await scanBundle(SITE, { get: site(VIBE).get, limits: { files: 2 } })).complete, false);
  assert.equal((await scanBundle(SITE, { get: site(VIBE).get, limits: { totalBytes: 10 } })).complete, false);
});

test("the page itself failing throws (the site is down)", async () => {
  await assert.rejects(scanBundle(SITE, { get: site({}).get }), SafeFetchError);
});

test("keys: one key in one file is reported once; other JWT roles are ignored", () => {
  assert.equal(findKeys(`${SERVICE} ${SERVICE}`, "/a.js").length, 1);
  assert.equal(findKeys(`${ANON} ${jwt("authenticated")} eyJub3QiOiJqc29u.eyJub3QiOiJqc29u.xxxxxx`, "/a.js").length, 0);
});

// ───────── the check that turns a scan into a proof ─────────

const target = (state: SiteScan | null): CheckTarget => ({ isInspected: () => false, countAsStranger: async () => null, scanSite: async () => state });
const SUPABASE_NAME = "NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY";
const check = (state: SiteScan | null, over: { symbol?: string | null; status?: string } = {}) =>
  CHECKS["secrets.service_key_client"]?.({ ruleId: "secrets.service_key_client", symbol: SUPABASE_NAME, status: "open", ...over }, brokenCatalog(), target(state));
const scanned = (over: object): SiteScan => ({ state: "scanned", scan: { files: 3, bytes: 10, keys: [], complete: true, ...over } });

test("bundle_secret: proven names the file; clean is not_reproduced; incomplete or unreachable is inconclusive; unverified saves nothing", async () => {
  const proven = await check(scanned({ keys: [{ path: "/assets/chunks/notes-7c1e.js", kind: "jwt", role: "service_role", preview: "eyJhbGciOiJI…" }] }));
  assert.equal(proven?.summary, "Your site sends your service key to every visitor, in /assets/chunks/notes-7c1e.js.");
  assert.deepEqual([proven?.result, proven?.checkId, proven?.kind], ["proven", "bundle_secret", "http_probe"]);
  assert.equal((await check(scanned({})))?.result, "not_reproduced");
  assert.equal((await check(scanned({ complete: false })))?.result, "inconclusive");
  assert.equal((await check({ state: "unreachable" }))?.summary, "We couldn't load your site.");
  assert.equal(await check(null), null);
});

// ───────── what may be saved ─────────

test("site address: https on a public name only, stored as the origin", () => {
  assert.deepEqual(checkSiteUrl(" https://App.example.com/some/page?x=1 "), { ok: true, url: "https://app.example.com" });
  assert.deepEqual(checkSiteUrl(""), { ok: true, url: null });
  for (const bad of ["http://app.com", "https://localhost", "https://127.0.0.1", "https://10.0.0.1", "https://[::1]", "https://intranet", "https://db.internal", "https://x.local", "https://user:pw@app.com", "app.com", "https://app.com /x"]) {
    assert.equal(checkSiteUrl(bad).ok, false, bad);
  }
});

test("key field: a secret key or service_role JWT gets the exact warning, however it is pasted", () => {
  for (const bad of ["sb_secret_your-key-here", "  sb_secret_your-key-here", '"sb_secret_your-key-here"', `Bearer ${SERVICE}`, SERVICE, "sbp_0000000000000000"]) {
    assert.deepEqual(checkKeyInput(bad), { ok: false, error: SECRET_KEY_MESSAGE }, bad.slice(0, 6));
  }
  assert.deepEqual(checkKeyInput(" sb_publishable_your-key-here "), { ok: true, key: "sb_publishable_your-key-here" });
  assert.equal(checkKeyInput(ANON).ok, true);
  assert.deepEqual(checkKeyInput(""), { ok: true, key: null });
  assert.equal(checkKeyInput("hello").ok, false);
});

// ───────── site verification ─────────

function verify(over: Partial<VerifyDeps> = {}) {
  const asked: string[] = [];
  const marked: string[] = [];
  const deps: VerifyDeps = {
    loadApp: async () => ({ productionUrl: SITE, token: "tok123" }),
    get: async (url) => {
      asked.push(url);
      return `${verifyLine("tok123")}\n`;
    },
    markVerified: async (url) => {
      marked.push(url);
      return true;
    },
    ...over,
  };
  return { deps, asked, marked };
}

test("verify: the right file on the saved site marks THAT address verified", async () => {
  const v = verify();
  assert.deepEqual(await verifySiteCore(v.deps), { ok: true });
  assert.deepEqual(v.asked, [`${SITE}${VERIFY_PATH}`]);
  assert.deepEqual(v.marked, [SITE]);
});

test("verify: wrong content, missing file, private address, no URL and a changed URL are refused with a reason", async () => {
  for (const [over, reason] of [
    [{ get: async () => "shipwright-verify=other" }, /doesn't match/],
    [{ get: async () => { throw new SafeFetchError("status", 404); } }, /couldn't find the file/],
    [{ get: async () => { throw new SafeFetchError("refused"); } }, /isn't a public website/],
    [{ get: async () => { throw new SafeFetchError("unreachable"); } }, /couldn't load your site/],
    [{ loadApp: async () => ({ productionUrl: null, token: "t" }) }, /address first/],
    [{ markVerified: async () => false }, /address changed/],
  ] as [Partial<VerifyDeps>, RegExp][]) {
    const warn = mock.method(console, "warn", () => {});
    const result = await verifySiteCore(verify(over).deps);
    warn.mock.restore();
    assert.equal(result.ok, false);
    assert.match(!result.ok ? result.reason : "", reason);
  }
});

// ───────── found in review ─────────

test("a website scan only settles Supabase keys: never an all-clear (or a proof) for another secret", async () => {
  const leaked = scanned({ keys: [{ path: "/a.js", kind: "jwt", role: "service_role", preview: "eyJhbGciOiJI…" }] });
  for (const symbol of ["NEXT_PUBLIC_OPENAI_API_KEY", "VITE_STRIPE_SECRET", "NEXT_PUBLIC_PRIVATE_KEY", null]) {
    for (const state of [leaked, scanned({})]) assert.equal((await check(state, { symbol }))?.result, "inconclusive", String(symbol));
  }
  for (const symbol of ["SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_SECRET_KEY", "VITE_SERVICE_KEY"]) assert.equal((await check(leaked, { symbol }))?.result, "proven", symbol);
});

test("a clean scan never takes back an earlier proof, and says it only covers the home page", async () => {
  assert.match((await check(scanned({})))?.summary ?? "", /3 files your home page loads/);
  assert.equal((await check(scanned({}), { status: "proven" }))?.result, "inconclusive");
});

test("an address that redirects says so, not 'couldn't load'", async () => {
  assert.match((await check({ state: "unreachable", reason: "redirect" }))?.summary ?? "", /redirects somewhere else/);
});

test("a page whose scripts all live on another origin is incomplete; own scripts plus an analytics tag is fine", async () => {
  assert.equal((await scanBundle(SITE, { get: site({ "/": '<script src="https://cdn.example.org/app.js"></script>' }).get })).complete, false);
  assert.equal((await scanBundle(SITE, { get: site({ ...VIBE }).get })).complete, true);
});

test("hostile input cannot freeze the scanner (every pattern is linear)", async () => {
  const started = Date.now();
  findKeys("eyJ".repeat(700_000), "/a.js");
  findKeys("sb_secret_".repeat(100_000), "/a.js");
  await scanBundle(SITE, { get: site({ "/": "<script ".repeat(200_000) }).get });
  await scanBundle(SITE, { get: site({ "/": "<link rel=modulepreload ".repeat(100_000) }).get });
  await scanBundle(SITE, { get: site({ "/": `"${"a".repeat(1_000_000)}` }).get });
  assert.ok(Date.now() - started < 5_000, `took ${Date.now() - started} ms`);
});

test("keys are still found when surrounded by other characters", () => {
  for (const text of [`x="${SERVICE}"`, `prefix_${SERVICE}`, `${SERVICE}.`, `a.b.${SERVICE}`]) assert.equal(findKeys(text, "/a.js").length, 1, text.slice(0, 10));
});

test("site address: trailing dots do not sneak localhost through", () => {
  for (const bad of ["https://localhost..", "https://foo.localhost..", "https://db.internal."]) assert.equal(checkSiteUrl(bad).ok, false, bad);
});
