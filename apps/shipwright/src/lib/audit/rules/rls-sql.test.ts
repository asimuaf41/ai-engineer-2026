import assert from "node:assert/strict";
import { test } from "node:test";
import { runRules } from "./index.ts";
import { migrations } from "./test-inputs.ts";

const on = (table: string) => `alter table public.${table} enable row level security;`;
const found = (texts: Record<string, string>, ruleId: string) => runRules(migrations(texts)).filter((f) => f.rule_id === ruleId);

// ───────────── rls.disabled ─────────────

test("rls.disabled: a table that never gets RLS is flagged (symbol = table, severity from the catalog)", () => {
  const [finding, ...rest] = found({ "1_init.sql": "create table public.profiles (id uuid primary key);" }, "rls.disabled");
  assert.equal(rest.length, 0);
  assert.equal(finding?.symbol, "profiles");
  assert.equal(finding?.severity, "critical");
  assert.equal(finding?.line, 1);
});

test("rls.disabled: RLS turned on in the same file, or in a LATER migration, is fine", () => {
  assert.deepEqual(found({ "1_init.sql": `create table public.notes (id int);\n${on("notes")}` }, "rls.disabled"), []);
  assert.deepEqual(found({ "1_init.sql": "create table public.notes (id int);", "2_rls.sql": on("notes") }, "rls.disabled"), []);
});

test("rls.disabled: turned off again later, it is flagged again", () => {
  const texts = { "1_init.sql": `create table public.notes (id int);\n${on("notes")}`, "2_off.sql": "alter table public.notes disable row level security;" };
  assert.equal(found(texts, "rls.disabled").length, 1);
});

test("rls.disabled: a table that is dropped later, or lives in another schema, is not flagged", () => {
  assert.deepEqual(found({ "1_a.sql": "create table public.tmp (id int);", "2_b.sql": "drop table if exists public.tmp cascade;" }, "rls.disabled"), []);
  assert.deepEqual(found({ "1_a.sql": "create table private.audit (id int);\ncreate table auth.extra (id int);" }, "rls.disabled"), []);
});

test("rls.disabled: schema defaults to public, case does not matter, quoted names keep their case", () => {
  assert.deepEqual(found({ "1_a.sql": 'CREATE TABLE IF NOT EXISTS Notes (id int);\nALTER TABLE NOTES ENABLE ROW LEVEL SECURITY;' }, "rls.disabled"), []);
  const [quoted] = found({ "1_a.sql": 'create table "Notes" (id int);\nalter table notes enable row level security;' }, "rls.disabled");
  assert.equal(quoted?.symbol, "Notes");
});

test("rls.disabled: SQL comments and strings that mention 'create table x' are not tables", () => {
  const sql = `-- create table x (id int);\n/* create table y (id int); */\nselect 1;\ninsert into logs values ('create table z (a int)');`;
  assert.deepEqual(found({ "1_a.sql": sql }, "rls.disabled"), []);
  assert.deepEqual(runRules(migrations({ "1_a.sql": sql })), []);
});

test("rls.disabled: the line is the line of the 'create table' (a comment above does not move it)", () => {
  const [finding] = found({ "1_a.sql": "-- the table\n\ncreate table public.t (\n  id int\n);" }, "rls.disabled");
  assert.equal(finding?.line, 3);
  assert.equal(finding?.end_line, 5);
});

// ───────────── rls.policy_always_true ─────────────

const table = `create table public.notes (id uuid primary key, user_id uuid);\n${on("notes")}\n`;

test("always_true: using (true) and with check (true) are flagged once per table (symbol = table)", () => {
  const sql = `${table}create policy "open" on public.notes for all using (true) with check (true);`;
  const list = found({ "1_a.sql": sql }, "rls.policy_always_true");
  assert.equal(list.length, 1);
  assert.equal(list[0]?.symbol, "notes");
  assert.equal(list[0]?.severity, "high");
});

test("always_true: with check (true) alone, and extra brackets, are flagged", () => {
  assert.equal(found({ "1_a.sql": `${table}create policy p on public.notes for insert with check (true);` }, "rls.policy_always_true").length, 1);
  assert.equal(found({ "1_a.sql": `${table}create policy p on public.notes for select using ( ( TRUE ) );` }, "rls.policy_always_true").length, 1);
});

test("always_true: a normal owner check is NOT flagged", () => {
  const sql = `${table}create policy "own rows" on public.notes for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);`;
  assert.deepEqual(runRules(migrations({ "1_a.sql": sql })), []);
});

test("always_true: 'true and ...' is a real check, and a service_role-only policy is not an open door", () => {
  assert.deepEqual(found({ "1_a.sql": `${table}create policy p on public.notes for all using (true and user_id is not null);` }, "rls.policy_always_true"), []);
  assert.deepEqual(found({ "1_a.sql": `${table}create policy p on public.notes for all to service_role using (true);` }, "rls.policy_always_true"), []);
});

test("always_true: a dropped policy is not flagged", () => {
  const texts = { "1_a.sql": `${table}create policy p on public.notes for all using (true);`, "2_b.sql": "drop policy p on public.notes;" };
  assert.deepEqual(found(texts, "rls.policy_always_true"), []);
});

// ───────────── rls.user_metadata_in_policy ─────────────

test("user_metadata: a policy that trusts user_metadata is flagged", () => {
  const sql = `${table}create policy admins on public.notes for all to authenticated using ((auth.jwt() -> 'user_metadata' ->> 'role') = 'admin');`;
  const [finding] = found({ "1_a.sql": sql }, "rls.user_metadata_in_policy");
  assert.equal(finding?.symbol, "notes");
  assert.equal(finding?.severity, "high");
});

test("user_metadata: app_metadata is fine", () => {
  const sql = `${table}create policy admins on public.notes for all to authenticated using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');`;
  assert.deepEqual(runRules(migrations({ "1_a.sql": sql })), []);
});

// ───────────── rls.definer_no_search_path ─────────────

const definer = (extra = "") => `create function public.make_me_admin() returns void language sql security definer ${extra} as $$ update public.profiles set role = 'admin'; $$;`;

test("definer: security definer without set search_path is flagged (symbol = function name)", () => {
  const [finding] = found({ "1_a.sql": definer() }, "rls.definer_no_search_path");
  assert.equal(finding?.symbol, "make_me_admin");
  assert.equal(finding?.severity, "medium");
});

test("definer: with set search_path it is fine; or replace works; a plain function is fine", () => {
  assert.deepEqual(found({ "1_a.sql": definer("set search_path = ''") }, "rls.definer_no_search_path"), []);
  assert.equal(found({ "1_a.sql": definer().replace("create function", "CREATE OR REPLACE FUNCTION") }, "rls.definer_no_search_path").length, 1);
  assert.deepEqual(found({ "1_a.sql": "create function public.add(a int, b int) returns int language sql as $$ select a + b $$;" }, "rls.definer_no_search_path"), []);
});

test("definer: the options may come AFTER the body", () => {
  const sql = "create function public.f() returns int as $$ select 1 $$ language sql security definer;";
  assert.equal(found({ "1_a.sql": sql }, "rls.definer_no_search_path").length, 1);
});

test("definer: the words only inside the function body do not count, and a later 'alter function … set search_path' fixes it", () => {
  const body = "create function public.f() returns text language sql as $$ select 'security definer' $$;";
  assert.deepEqual(found({ "1_a.sql": body }, "rls.definer_no_search_path"), []);
  assert.deepEqual(found({ "1_a.sql": definer(), "2_b.sql": "alter function public.make_me_admin() set search_path = '';" }, "rls.definer_no_search_path"), []);
});

test("always_true: an 'alter policy' that fixes the rule removes the finding (and one that breaks it adds it)", () => {
  const open = `${table}create policy p on public.notes for all using (true);`;
  assert.deepEqual(found({ "1_a.sql": open, "2_b.sql": "alter policy p on public.notes using ((select auth.uid()) = user_id);" }, "rls.policy_always_true"), []);
  const safe = `${table}create policy p on public.notes for all using ((select auth.uid()) = user_id);`;
  assert.equal(found({ "1_a.sql": safe, "2_b.sql": "alter policy p on public.notes using (true);" }, "rls.policy_always_true").length, 1);
});

test("user_metadata: an 'alter policy' that moves to app_metadata fixes it", () => {
  const bad = `${table}create policy p on public.notes for all using ((auth.jwt() -> 'user_metadata' ->> 'role') = 'admin');`;
  const fix = "alter policy p on public.notes using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');";
  assert.deepEqual(found({ "1_a.sql": bad, "2_b.sql": fix }, "rls.user_metadata_in_policy"), []);
});

test("definer: a dropped function is not reported, and the same name in another schema is a different function", () => {
  assert.deepEqual(found({ "1_a.sql": definer(), "2_b.sql": "drop function public.make_me_admin();" }, "rls.definer_no_search_path"), []);
  const safeElsewhere = definer("set search_path = ''").replace("public.make_me_admin", "private.make_me_admin");
  assert.equal(found({ "1_a.sql": definer(), "2_b.sql": safeElsewhere }, "rls.definer_no_search_path").length, 1);
});

test("definer: a body with ';' inside is one statement, and a safe replacement removes the finding", () => {
  const texts = { "1_a.sql": definer(), "2_b.sql": definer("set search_path = ''").replace("create function", "create or replace function") };
  assert.deepEqual(found(texts, "rls.definer_no_search_path"), []);
});
