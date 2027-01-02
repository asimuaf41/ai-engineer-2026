// The four template fixes against the golden files (course: day-18-files/template-fixes), on the planted bugs of the Vibe Notes demo repo.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runRules } from "../../audit/rules/index.ts";
import { migrations } from "../../audit/rules/test-inputs.ts";
import type { Finding } from "../../audit/schema.ts";
import { applyEdits, isApplyError } from "../apply.ts";
import { runFixChecks } from "../checks.ts";
import { guardEdits } from "../guard.ts";
import { nextMigrationPath } from "../migration-name.ts";
import { TEMPLATES, templateSlug } from "./index.ts";

const read = (url: URL) => readFileSync(url, "utf8");
const INIT = read(new URL("../../../../evals/audit/golden/fixtures/vibe-notes/supabase/migrations/20261101000000_init.sql.txt", import.meta.url));
const golden = (name: string) => read(new URL(`./__golden__/${name}`, import.meta.url));
const NEW_PATH = nextMigrationPath(["supabase/migrations/20261101000000_init.sql"], new Date("2026-12-06T10:00:00Z"), "x");

const inputs = migrations({ "20261101000000_init.sql": INIT });
const findings = runRules(inputs);
const pick = (ruleId: string, symbol?: string): Finding => {
  const found = findings.find((finding) => finding.rule_id === ruleId && (symbol === undefined || finding.symbol === symbol));
  assert.ok(found, `the rules should find ${ruleId} ${symbol ?? ""}`);
  return found;
};

function make(finding: Finding, source = inputs) {
  const template = TEMPLATES[finding.rule_id];
  assert.ok(template, `a template for ${finding.rule_id}`);
  return template({
    finding: { ruleId: finding.rule_id, symbol: finding.symbol ?? null, path: finding.file_path, fingerprint: finding.fingerprint },
    migrations: source,
    newMigrationPath: NEW_PATH,
  });
}

const CASES: { rule: string; symbol?: string; file: string }[] = [
  { rule: "rls.disabled", symbol: "profiles", file: "rls.disabled.profiles.sql" },
  { rule: "rls.policy_always_true", symbol: "notes", file: "rls.policy_always_true.notes.sql" },
  { rule: "rls.definer_no_search_path", symbol: "make_me_admin", file: "rls.definer_no_search_path.make_me_admin.sql" },
  { rule: "perf.missing_fk_index", file: "perf.missing_fk_index.sql" },
];

for (const { rule, symbol, file } of CASES) {
  test(`golden: ${rule} makes exactly the course's SQL`, () => {
    const result = make(pick(rule, symbol));
    assert.ok(result, "the template applies");
    assert.equal(result.edits.length, 1);
    assert.equal(result.edits[0]?.kind, "create");
    assert.equal(result.edits[0]?.path, NEW_PATH);
    assert.equal(result.edits[0]?.replace, golden(file));
  });

  test(`full pipeline: ${rule} applies, passes the guard, parses and the problem is gone`, () => {
    const finding = pick(rule, symbol);
    const result = make(finding);
    assert.ok(result);
    const applied = applyEdits(new Map(), result.edits);
    assert.ok(!isApplyError(applied));
    if (isApplyError(applied)) return;
    const guard = guardEdits(result.edits, { files: new Map(), migrationPaths: ["supabase/migrations/20261101000000_init.sql"], knownEnvVars: new Set(), changedLines: applied.stats.linesAdded + applied.stats.linesRemoved });
    assert.deepEqual(guard.refusals, []);
    const checks = runFixChecks({ edits: result.edits, original: new Map(), ruleInputs: inputs, resolves: result.resolves });
    assert.deepEqual({ applies: checks.applies, parses: checks.parses, ruleRerun: checks.ruleRerun }, { applies: true, parses: true, ruleRerun: "gone" });
    assert.ok(result.note.whatWasWrong.length > 10 && result.note.howToTest.length >= 2 && result.undoSql.length > 0);
  });
}

test("the profiles fix has a SELECT policy only: never update or all (pre-mortem rule)", () => {
  const sql = make(pick("rls.disabled", "profiles"))?.edits[0]?.replace ?? "";
  assert.match(sql, /enable row level security/);
  assert.match(sql, /for select/);
  assert.doesNotMatch(sql, /for update|for all|for insert|for delete/i);
});

test("a table without plan/role columns gets owner policies for every action, and RLS on always comes with a policy", () => {
  const source = migrations({
    "20261101000000_init.sql": `create table public.profiles (id uuid primary key references auth.users (id), name text);
create table public.todos (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users (id), title text);`,
  });
  const result = make(runRules(source).find((finding) => finding.rule_id === "rls.disabled" && finding.symbol === "todos") as Finding, source);
  assert.ok(result);
  const sql = result.edits[0]?.replace ?? "";
  assert.match(sql, /enable row level security/);
  for (const action of ["select", "insert", "update", "delete"]) assert.match(sql, new RegExp(`for ${action}`));
  assert.match(sql, /\(select auth\.uid\(\)\) = user_id/);
});

test("no owner column found: the template says null (the AI plan)", () => {
  const source = migrations({ "20261101000000_init.sql": "create table public.events (id bigint primary key, name text, org_name text);" });
  const finding = runRules(source).find((item) => item.rule_id === "rls.disabled") as Finding;
  assert.equal(make(finding, source), null);
});

test("an owner column that does not point at auth.users or profiles is not trusted", () => {
  const source = migrations({ "20261101000000_init.sql": "create table public.posts (id uuid primary key, user_id uuid, title text);" });
  assert.equal(make(runRules(source).find((item) => item.rule_id === "rls.disabled") as Finding, source), null);
});

test("definer function with an unqualified table: the template says null (never guess a search_path)", () => {
  const source = migrations({
    "20261101000000_init.sql": `create table public.profiles (id uuid primary key references auth.users (id), role text);
create function public.promote() returns void language sql security definer as $$ update profiles set role = 'admin'; $$;`,
  });
  const finding = runRules(source).find((item) => item.rule_id === "rls.definer_no_search_path") as Finding;
  assert.ok(finding);
  assert.equal(make(finding, source), null);
});

test("definer function with arguments gets the right signature", () => {
  const source = migrations({
    "20261101000000_init.sql": `create table public.profiles (id uuid primary key references auth.users (id), role text);
create function public.grant_role(p_id uuid, p_role text default 'user') returns void language sql security definer as $$ update public.profiles set role = p_role where id = p_id; $$;`,
  });
  const finding = runRules(source).find((item) => item.rule_id === "rls.definer_no_search_path") as Finding;
  const result = make(finding, source);
  assert.match(result?.edits[0]?.replace ?? "", /alter function public\.grant_role\(uuid, text\) set search_path = '';/);
});

test("perf: one fix resolves every missing index, and the problem is gone after it", () => {
  const result = make(pick("perf.missing_fk_index"));
  assert.equal(result?.resolves.length, 2);
  assert.match(result?.note.whatWasWrong ?? "", /2 columns/);
});

test("migration name: the slug says what it is for, and the timestamp is newer than the newest migration", () => {
  assert.equal(templateSlug("rls.disabled", "profiles"), "rls_disabled_profiles");
  assert.equal(templateSlug("perf.missing_fk_index", "notes.author_id"), "perf_missing_fk_index_notes_author_id");
  assert.equal(nextMigrationPath(["supabase/migrations/20261101000000_init.sql"], new Date("2026-12-06T10:00:00Z"), "rls_disabled_profiles"), "supabase/migrations/20261206100000_shipwright_rls_disabled_profiles.sql");
  assert.equal(nextMigrationPath(["supabase/migrations/20270101000000_later.sql"], new Date("2026-12-06T10:00:00Z"), "x"), "supabase/migrations/20270101000001_shipwright_x.sql");
  assert.equal(nextMigrationPath([], new Date("2026-12-06T10:00:00Z"), "A b!"), "supabase/migrations/20261206100000_shipwright_a_b.sql");
});

// ───────────── review findings: the template must not guess ─────────────
const fixFor = (sql: string, ruleId: string, symbol?: string) => {
  const source = migrations({ "20261101000000_init.sql": sql });
  const found = runRules(source).find((item) => item.rule_id === ruleId && (symbol === undefined || item.symbol === symbol));
  assert.ok(found, `the rules should find ${ruleId}`);
  return make(found, source);
};

test("a table with other power flags (is_pro, credits, stripe_*) gets a SELECT policy only", () => {
  for (const column of ["is_pro boolean", "credits int", "stripe_customer_id text", "tier text", "banned boolean"]) {
    const result = fixFor(`create table public.accounts (id uuid primary key, user_id uuid not null references auth.users (id), ${column});`, "rls.disabled", "accounts");
    const sql = result?.edits[0]?.replace ?? "";
    assert.match(sql, /for select/, column);
    assert.doesNotMatch(sql, /for update|for insert|for delete|for all/i, column);
  }
});

test("a table that is a profile (its id points at auth.users) never gets an update policy", () => {
  const result = fixFor("create table public.members (id uuid primary key references auth.users (id), display_name text);", "rls.disabled", "members");
  assert.doesNotMatch(result?.edits[0]?.replace ?? "", /for update|for all/i);
});

test("rls.disabled: a table that already has a policy is left to a person (turning RLS on would make that policy live)", () => {
  const sql = `create table public.todos (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users (id));
create policy "anyone" on public.todos for select using (true);`;
  assert.equal(fixFor(sql, "rls.disabled", "todos"), null);
});

test("rls.policy_always_true: an open SELECT-only policy may be on purpose (public reading), so the template says null", () => {
  const sql = `create table public.posts (id uuid primary key default gen_random_uuid(), author_id uuid not null references auth.users (id));
alter table public.posts enable row level security;
create policy "public read" on public.posts for select using (true);`;
  assert.equal(fixFor(sql, "rls.policy_always_true", "posts"), null);
});

test("a table named like an SQL reserved word is left to a person (the name would need quotes)", () => {
  const sql = `create table public."order" (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users (id));`;
  const source = migrations({ "20261101000000_init.sql": sql });
  const found = runRules(source).find((item) => item.rule_id === "rls.disabled");
  assert.ok(found);
  assert.equal(make(found, source), null);
});

test("columns that were dropped or renamed later are not used as the owner column", () => {
  const base = "create table public.notes (id uuid primary key default gen_random_uuid(), author_id uuid not null references auth.users (id), title text);";
  assert.equal(fixFor(`${base}\nalter table public.notes drop column author_id;`, "rls.disabled", "notes"), null);
  assert.equal(fixFor(`${base}\nalter table public.notes rename column author_id to writer_id;`, "rls.disabled", "notes"), null);
  const renamedTo = fixFor(`${base}\nalter table public.notes rename column title to heading;`, "rls.disabled", "notes");
  assert.match(renamedTo?.edits[0]?.replace ?? "", /= author_id/);
});

test("definer function that casts to a type without a schema is left to a person", () => {
  const base = (cast: string) => `create table public.profiles (id uuid primary key references auth.users (id), role text);
create function public.f() returns void language sql security definer as $$ update public.profiles set role = 'x'::${cast} where id = auth.uid(); $$;`;
  assert.equal(fixFor(base("app_role"), "rls.definer_no_search_path", "f"), null);
  assert.notEqual(fixFor(base("text"), "rls.definer_no_search_path", "f"), null);
});

test("perf: two columns whose index names would be cut to the same name are left to a person", () => {
  const table = "t".repeat(62);
  const sql = `create table public.${table} (id uuid primary key, a1 uuid references auth.users (id), a2 uuid references auth.users (id));`;
  assert.equal(fixFor(sql, "perf.missing_fk_index"), null);
});

const posts = (rls: boolean, policy: string) => `create table public.posts (id uuid primary key default gen_random_uuid(), author_id uuid not null references auth.users (id));
${rls ? "alter table public.posts enable row level security;" : ""}
${policy}`;

test("rls.policy_always_true: words in the policy NAME are not read as its 'for' clause", () => {
  assert.equal(fixFor(posts(true, `create policy "Enable read access for all users" on public.posts for select using (true);`), "rls.policy_always_true", "posts"), null);
  const insertOnly = fixFor(posts(true, `create policy "inserts for all" on public.posts for insert with check (true);`), "rls.policy_always_true", "posts");
  const sql = insertOnly?.edits[0]?.replace ?? "";
  assert.match(sql, /for insert/);
  assert.doesNotMatch(sql, /for select|for update|for delete/);
});

test("rls.policy_always_true: with RLS off, new policies would protect nothing, so the template says null", () => {
  assert.equal(fixFor(posts(false, `create policy "anyone" on public.posts using (true);`), "rls.policy_always_true", "posts"), null);
});

const definer = (body: string, language = "sql") => `create table public.a (id uuid primary key);
create function public.f() returns void language ${language} security definer as $$ ${body} $$;`;

test("definer: a table hidden in a comma list or after delete ... using is left to a person", () => {
  for (const body of ["select 1 from public.a, b;", "select 1 from public.a x, b where true;", "delete from public.a using b where a.id = b.id;"]) {
    assert.equal(fixFor(definer(body), "rls.definer_no_search_path", "f"), null, body);
  }
  assert.notEqual(fixFor(definer("select coalesce(x.id, null) from public.a x join public.a y on x.id = y.id;"), "rls.definer_no_search_path", "f"), null);
});

test("definer: a declared or cast type without a schema is left to a person", () => {
  for (const body of ["declare v app_role; begin null; end", "declare n int; v app_role := null; begin null; end", "begin perform cast('x' as app_role); end"]) {
    assert.equal(fixFor(definer(body, "plpgsql"), "rls.definer_no_search_path", "f"), null, body);
  }
  const fine = fixFor(definer("declare v public.app_role; n constant timestamp with time zone := now(); begin null; end", "plpgsql"), "rls.definer_no_search_path", "f");
  assert.notEqual(fine, null);
  assert.doesNotMatch(fine?.edits[0]?.replace ?? "", /\(\)\), so/);
});

test("billing and membership tables are left to a person: 'edit my own row' would hand out access", () => {
  for (const [table, extra] of [["subscriptions", "status text"], ["memberships", "org_id uuid"], ["team_members", "org_id uuid"], ["plans_of_user", "price_id text"]] as const) {
    const sql = `create table public.${table} (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users (id), ${extra});`;
    assert.equal(fixFor(sql, "rls.disabled", table), null, table);
  }
});

test("definer: anything we cannot read for certain is left to a person", () => {
  const bodies = [
    'delete from "sessions"',
    "begin truncate sessions; end",
    "delete from only sessions",
    "select id from public.docs order by embedding <=> embedding limit 5",
    "begin execute 'delete from sessions'; end",
    "begin lock sessions; end",
  ];
  for (const body of bodies) assert.equal(fixFor(definer(body, "plpgsql"), "rls.definer_no_search_path", "f"), null, body);
  const ordinary = "/* tidy up */ update public.a set id = id where id = auth.uid() and 1 + 1 >= 2 and 'a' || 'b' <> 'c';";
  assert.notEqual(fixFor(definer(ordinary), "rls.definer_no_search_path", "f"), null);
});

test("money and team tables are left to a person", () => {
  const cases = [["user_credits", "amount int"], ["orders", "status text, total int"], ["team_users", "team_id uuid"], ["documents", "org_id uuid"], ["transfers", "amount int"]] as const;
  for (const [table, extra] of cases) {
    const sql = `create table public.${table} (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users (id), ${extra});`;
    assert.equal(fixFor(sql, "rls.disabled", table), null, table);
  }
});
