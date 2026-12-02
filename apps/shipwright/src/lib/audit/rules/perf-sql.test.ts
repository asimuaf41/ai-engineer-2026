import assert from "node:assert/strict";
import { test } from "node:test";
import { runRules } from "./index.ts";
import { migrations } from "./test-inputs.ts";

const rls = (...tables: string[]) => tables.map((t) => `alter table public.${t} enable row level security;`).join("\n");
const missing = (texts: Record<string, string>) => runRules(migrations(texts)).filter((f) => f.rule_id === "perf.missing_fk_index");
const symbols = (texts: Record<string, string>) => missing(texts).map((f) => f.symbol);

const profiles = "create table public.profiles (id uuid primary key references auth.users (id) on delete cascade);";

test("fk: a foreign key with no index is flagged (symbol = table.column, severity from the catalog)", () => {
  const sql = `${profiles}\ncreate table public.notes (id uuid primary key, author_id uuid not null references public.profiles (id));\n${rls("profiles", "notes")}`;
  const list = missing({ "1_a.sql": sql });
  assert.deepEqual(list.map((f) => f.symbol), ["notes.author_id"]);
  assert.equal(list[0]?.severity, "medium");
  assert.equal(list[0]?.line, 2);
});

test("fk: a primary-key foreign key (profiles.id) is already indexed: no finding", () => {
  assert.deepEqual(symbols({ "1_a.sql": `${profiles}\n${rls("profiles")}` }), []);
});

test("fk: a foreign key with an index, in the same file or a later migration, is fine", () => {
  const table = "create table public.notes (id uuid primary key, author_id uuid references public.profiles (id));";
  assert.deepEqual(symbols({ "1_a.sql": `${table}\ncreate index notes_author_idx on public.notes (author_id);` }), []);
  assert.deepEqual(symbols({ "1_a.sql": table, "2_b.sql": "create index concurrently if not exists notes_author_idx on notes using btree (author_id);" }), []);
});

test("fk: a composite index counts only when the column comes FIRST", () => {
  const table = "create table public.notes (id uuid primary key, author_id uuid references public.profiles (id), created_at timestamptz);";
  assert.deepEqual(symbols({ "1_a.sql": `${table}\ncreate index a on public.notes (author_id, created_at);` }), []);
  assert.deepEqual(symbols({ "1_a.sql": `${table}\ncreate index a on public.notes (created_at, author_id);` }), ["notes.author_id"]);
});

test("fk: an index on another table, or on an expression, does not count", () => {
  const table = "create table public.notes (id uuid primary key, author_id uuid references public.profiles (id));";
  assert.deepEqual(symbols({ "1_a.sql": `${table}\ncreate index a on public.other (author_id);` }), ["notes.author_id"]);
  assert.deepEqual(symbols({ "1_a.sql": `${table}\ncreate index a on public.notes (lower(author_id::text));` }), ["notes.author_id"]);
});

test("fk: a column that is the first column of a primary key or a unique constraint is indexed", () => {
  const sql = [
    "create table public.a (user_id uuid references public.profiles (id), org_id uuid references public.orgs (id), primary key (user_id, org_id));",
    "create table public.b (owner_id uuid unique references public.profiles (id));",
    "create table public.c (owner_id uuid references public.profiles (id), unique (owner_id));",
  ].join("\n");
  assert.deepEqual(symbols({ "1_a.sql": sql }), ["a.org_id"]); // org_id is second in the key: not indexed on its own
});

test("fk: table-level 'foreign key (...)' and 'alter table ... add' forms are read", () => {
  const sql = [
    "create table public.a (id uuid primary key, owner_id uuid, constraint a_owner foreign key (owner_id) references public.profiles (id));",
    "create table public.b (id uuid primary key);",
    "alter table public.b add column owner_id uuid references public.profiles (id);",
    "create table public.c (id uuid primary key, owner_id uuid);",
    "alter table public.c add constraint c_owner foreign key (owner_id) references public.profiles (id);",
  ].join("\n");
  assert.deepEqual(symbols({ "1_a.sql": sql }).sort(), ["a.owner_id", "b.owner_id", "c.owner_id"]);
});

test("fk: a dropped table has no findings, and a comment that mentions 'references' is ignored", () => {
  assert.deepEqual(symbols({ "1_a.sql": "create table public.t (id uuid primary key, x uuid references public.p (id));", "2_b.sql": "drop table public.t;" }), []);
  assert.deepEqual(symbols({ "1_a.sql": "create table public.t (id uuid primary key); -- x uuid references public.p (id)" }), []);
});

test("fk: the word 'unique' or 'primary key' inside a string or a comment does not make a column indexed", () => {
  const sql = "create table public.notes (id uuid primary key, author_id uuid references public.profiles (id), label text default 'unique primary key');";
  assert.deepEqual(symbols({ "1_a.sql": sql }), ["notes.author_id"]);
  const sql2 = "create table public.t (id uuid primary key, owner_id uuid references public.profiles (id) /* unique */);";
  assert.deepEqual(symbols({ "1_a.sql": sql2 }), ["t.owner_id"]);
});

test("fk: a huge table (800 columns) is read quickly", () => {
  const columns = Array.from({ length: 800 }, (_, i) => `c${i} uuid references public.profiles (id)`).join(",\n  ");
  const start = Date.now();
  assert.equal(symbols({ "1_a.sql": `create table public.wide (\n  id uuid primary key,\n  ${columns}\n);` }).length, 800);
  assert.ok(Date.now() - start < 2000);
});

test("fk: tables in other schemas are not checked", () => {
  assert.deepEqual(symbols({ "1_a.sql": "create table private.t (id uuid primary key, x uuid references public.p (id));" }), []);
});
