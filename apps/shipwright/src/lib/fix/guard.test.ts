import assert from "node:assert/strict";
import { test } from "node:test";
import { guardEdits, type GuardContext } from "./guard.ts";
import type { FixEdit } from "./types.ts";

const NEWEST = "supabase/migrations/20261101000000_init.sql";
const ctx = (over: Partial<GuardContext> = {}): GuardContext => ({
  files: new Map([["src/lib/mail.ts", 'const url = "https://api.mail.example/v1";\nconst key = process.env.MAIL_KEY;\n']]),
  migrationPaths: [NEWEST],
  knownEnvVars: new Set(["MAIL_KEY"]),
  changedLines: 5,
  ...over,
});
const create = (path: string, replace = "select 1;\n"): FixEdit => ({ path, kind: "create", replace });
const refused = (edits: FixEdit[], over: Partial<GuardContext> = {}) => guardEdits(edits, ctx(over)).refusals;

test("guard: a good new migration passes with nothing to say", () => {
  const result = guardEdits([create("supabase/migrations/20261206000000_shipwright_rls_disabled_profiles.sql")], ctx());
  assert.deepEqual(result, { refusals: [], flags: [], setupSteps: [] });
});

test("guard refuses .github/workflows/ci.yml", () => {
  const result = refused([create(".github/workflows/ci.yml")]);
  assert.equal(result.length, 1);
  assert.match(result[0] ?? "", /\.github/);
});

test("guard refuses package.json, in the root and in a folder", () => {
  assert.equal(refused([{ path: "package.json", kind: "replace", find: "a", replace: "b" }]).length, 1);
  assert.equal(refused([{ path: "apps/web/package.json", kind: "replace", find: "a", replace: "b" }]).length, 1);
});

test("guard refuses lock files", () => {
  for (const path of ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lockb", "apps/x/Cargo.lock"]) {
    assert.equal(refused([create(path)]).length, 1, path);
  }
});

test("guard refuses editing an existing migration (20261101000000_init.sql)", () => {
  const result = refused([{ path: NEWEST, kind: "replace", find: "a", replace: "b" }]);
  assert.equal(result.length, 1);
  assert.match(result[0] ?? "", /NEW migration/);
});

test("guard refuses a new migration with an old timestamp", () => {
  const result = refused([create("supabase/migrations/20260101000000_shipwright_old.sql")]);
  assert.equal(result.length, 1);
  assert.match(result[0] ?? "", /not newer/);
});

test("guard refuses a timestamp equal to the newest one", () => {
  assert.equal(refused([create("supabase/migrations/20261101000000_shipwright_same.sql")]).length, 1);
});

test("guard refuses a migration that is not named shipwright_<name>.sql", () => {
  assert.equal(refused([create("supabase/migrations/20261206000000_fix.sql")]).length, 1);
  assert.equal(refused([create("supabase/migrations/20261206_shipwright_x.sql")]).length, 1);
  assert.equal(refused([create("supabase/migrations/20261206000000_shipwright_Bad-Name.sql")]).length, 1);
});

test("guard refuses a new website host (https://evil.example) but allows one the file already uses", () => {
  const edit = (replace: string): FixEdit => ({ path: "src/lib/mail.ts", kind: "replace", find: 'const key = process.env.MAIL_KEY;', replace });
  const bad = refused([edit('fetch("https://evil.example/steal");')]);
  assert.equal(bad.length, 1);
  assert.match(bad[0] ?? "", /evil\.example/);
  assert.deepEqual(refused([edit('fetch("https://api.mail.example/v2");')]), []);
});

test("guard refuses a fake sk_live_ key, an sb_secret_ key, a JWT and an AWS key", () => {
  const keys = [
    `const k = "${"sk_live_"}${"a".repeat(24)}";`,
    `const k = "${"sb_secret_"}${"a".repeat(24)}";`,
    `const k = "${"eyJhbGciOiJIUzI1NiJ9"}.${"eyJzdWIiOiIxMjM0NTY3ODkwIn0"}.${"abcdefghijk"}";`,
    `const k = "${"AKIA"}${"A".repeat(16)}";`,
  ];
  for (const text of keys) {
    const result = refused([{ path: "src/lib/mail.ts", kind: "replace", find: "const url", replace: text }]);
    assert.equal(result.length, 1, text.slice(0, 12));
    assert.doesNotMatch(result[0] ?? "", /aaaa|AAAA/, "the refusal never repeats the key");
  }
});

test("guard refuses eval(, new Function( and child_process", () => {
  for (const text of ["eval(x)", "new Function('a')", 'import cp from "node:child_process";']) {
    assert.equal(refused([{ path: "src/lib/mail.ts", kind: "replace", find: "const url", replace: text }]).length, 1, text);
  }
});

test("guard refuses a base64 run longer than 200 characters", () => {
  assert.equal(refused([create("src/blob.ts", `const x = "${"A".repeat(201)}";`)]).length, 1);
  assert.equal(refused([create("src/blob.ts", `const x = "${"A".repeat(199)}";`)]).length, 0);
});

test("guard refuses absolute paths, .., .env files, .git and node_modules", () => {
  for (const path of ["/etc/passwd", "C:\\x.ts", "../x.ts", "src/../../x.ts", ".env", ".env.local", "apps/web/.env.production", ".git/config", "node_modules/x/index.js"]) {
    assert.equal(refused([create(path)]).length, 1, path);
  }
});

test("guard refuses files that are not text code (images, json, yaml)", () => {
  for (const path of ["logo.png", "data.json", "config.yml", "run.sh", "Makefile"]) assert.equal(refused([create(path)]).length, 1, path);
  for (const path of ["a.ts", "a.tsx", "a.js", "a.jsx", "a.mjs", "a.cjs", "a.sql", "a.md"]) assert.equal(refused([create(`src/${path}`)]).length, 0, path);
});

test("guard refuses more than 4 files and more than 150 changed lines", () => {
  const five = ["a", "b", "c", "d", "e"].map((name) => create(`src/${name}.ts`));
  assert.equal(refused(five).length, 1);
  assert.equal(refused(five.slice(0, 4)).length, 0);
  assert.equal(refused([create("src/a.ts")], { changedLines: 151 }).length, 1);
  assert.equal(refused([create("src/a.ts")], { changedLines: 150 }).length, 0);
});

test("guard flags a new env var name and adds a setup step; a known name is silent", () => {
  const edit = (name: string): FixEdit => ({ path: "src/lib/mail.ts", kind: "replace", find: "const url", replace: `const v = process.env.${name};` });
  const flagged = guardEdits([edit("STRIPE_WEBHOOK_SECRET")], ctx());
  assert.deepEqual(flagged.refusals, []);
  assert.deepEqual(flagged.setupSteps, ["Add STRIPE_WEBHOOK_SECRET to your environment variables"]);
  assert.equal(flagged.flags.length, 1);
  assert.deepEqual(guardEdits([edit("MAIL_KEY")], ctx()).setupSteps, []);
  const bracket = guardEdits([{ path: "src/lib/mail.ts", kind: "replace", find: "const url", replace: 'const v = process.env["NEW_ONE"];' }], ctx());
  assert.deepEqual(bracket.setupSteps, ["Add NEW_ONE to your environment variables"]);
});

test("guard flags removed lines that mention auth, verify, signature or policy", () => {
  const result = guardEdits([{ path: "src/lib/mail.ts", kind: "replace", find: "if (!verifySignature(req)) return;\nconst url", replace: "const url" }], ctx());
  assert.deepEqual(result.refusals, []);
  assert.equal(result.flags.length, 1);
  assert.match(result.flags[0] ?? "", /mentions "verify"/);
  const author = guardEdits([{ path: "src/lib/mail.ts", kind: "replace", find: "const author = 1;\nconst url", replace: "const url" }], ctx());
  assert.deepEqual(author.flags, [], "the word author is not a sign of removed protection");
});

test("guard: path tricks do not get around the refuse list (case, ./, //, backslash, null byte)", () => {
  const bad = [
    ".ENV.ts",
    ".Env.local.ts",
    "src/.ENV/x.ts",
    ".GitHub/workflows/ci.yml",
    ".GIT/config.ts",
    "Node_Modules/x/index.js",
    "Package.json",
    "PNPM-LOCK.yaml",
    "./supabase/migrations/20261101000000_init.sql",
    "supabase//migrations/20261101000000_init.sql",
    "supabase\\migrations\\20261101000000_init.sql",
    "src/./a.ts",
    "src/a.ts\0.png",
    "src/a.ts/",
  ];
  for (const path of bad) assert.equal(refused([create(path)]).length >= 1, true, JSON.stringify(path));
  const oldMigration = (path: string) => refused([{ path, kind: "replace", find: "a", replace: "b" }]).length;
  assert.equal(oldMigration("Supabase/Migrations/20261101000000_init.sql"), 1, "a different case is still the migrations folder");
});

test("guard: more ways to a new website, and more key shapes", () => {
  const edit = (replace: string): FixEdit => ({ path: "src/lib/mail.ts", kind: "replace", find: "const url", replace });
  for (const text of ['fetch("//evil.example/x")', 'new WebSocket("wss://evil.example")', 'fetch("ftp://evil.example/a")', 'fetch("https:\\\\evil.example")']) {
    assert.equal(refused([edit(text)]).length >= 1, true, text);
  }
  assert.deepEqual(refused([edit("// see the docs, not a link\nconst x = 1;")]), [], "a plain comment is not a link");
  for (const key of ["sk-ant-" + "a".repeat(20), "ghp_" + "a".repeat(30), "github_pat_" + "a".repeat(30), "sk-proj-" + "a".repeat(20)]) {
    assert.equal(refused([edit(`const k = "${key}";`)]).length >= 1, true, key.slice(0, 8));
  }
});

test("guard refuses hidden and direction-changing characters", () => {
  assert.match(refused([create("supabase/migrations/20261207000000_shipwright_x.sql", 'drop policy "a\u202eb" on public.t;\n')]).join(" "), /hidden characters/);
});
