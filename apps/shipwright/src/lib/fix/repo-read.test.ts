import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_FILE_BYTES, RepoReadError } from "./repo-errors.ts";
import { listMigrationPaths, readTextAtSha, type ContentsClient } from "./repo-read.ts";

const SHA = "a".repeat(40);
const file = (text: string, size = Buffer.byteLength(text)) => ({ type: "file", size, content: Buffer.from(text).toString("base64") });
const client = (answer: (path: string) => unknown): ContentsClient => ({
  rest: { repos: { getContent: async ({ path }) => ({ data: answer(path) }) } },
});
const failing = (status: number): ContentsClient => ({
  rest: { repos: { getContent: async () => Promise.reject(Object.assign(new Error("secret detail from GitHub"), { status })) } },
});

test("readTextAtSha: reads a file at the commit it is asked for", async () => {
  const seen: unknown[] = [];
  const spy: ContentsClient = { rest: { repos: { getContent: async (args) => (seen.push(args), { data: file("select 1;\n") }) } } };
  assert.equal(await readTextAtSha(spy, "asim/notes", "a.sql", SHA), "select 1;\n");
  assert.deepEqual(seen, [{ owner: "asim", repo: "notes", path: "a.sql", ref: SHA }]);
});

test("readTextAtSha: a missing file is null; other GitHub errors are our plain message, never GitHub's", async () => {
  assert.equal(await readTextAtSha(failing(404), "asim/notes", "a.ts", SHA), null);
  await assert.rejects(readTextAtSha(failing(500), "asim/notes", "a.ts", SHA), (error: unknown) => {
    assert.ok(error instanceof RepoReadError);
    assert.equal(error.message, "We couldn't read your code. Try again.");
    assert.equal(error.status, 500);
    return true;
  });
});

test("readTextAtSha: refuses a file over 300 KB, a folder, a bad repo name and a branch name instead of a commit", async () => {
  await assert.rejects(readTextAtSha(client(() => file("x", MAX_FILE_BYTES + 1)), "asim/notes", "a.ts", SHA), RepoReadError);
  await assert.rejects(readTextAtSha(client(() => file("x".repeat(MAX_FILE_BYTES + 1), 10)), "asim/notes", "a.ts", SHA), RepoReadError);
  await assert.rejects(readTextAtSha(client(() => []), "asim/notes", "src", SHA), RepoReadError);
  await assert.rejects(readTextAtSha(client(() => file("x")), "not a repo", "a.ts", SHA), RepoReadError);
  await assert.rejects(readTextAtSha(client(() => file("x")), "asim/notes", "a.ts", "main"), RepoReadError);
});

test("listMigrationPaths: only the .sql files of supabase/migrations, oldest first", async () => {
  const listing = client((path) => {
    assert.equal(path, "supabase/migrations");
    return [
      { type: "file", path: "supabase/migrations/20261102000000_b.sql" },
      { type: "file", path: "supabase/migrations/20261101000000_a.sql" },
      { type: "file", path: "supabase/migrations/README.md" },
      { type: "dir", path: "supabase/migrations/old.sql" },
    ];
  });
  assert.deepEqual(await listMigrationPaths(listing, "asim/notes", SHA), ["supabase/migrations/20261101000000_a.sql", "supabase/migrations/20261102000000_b.sql"]);
  assert.deepEqual(await listMigrationPaths(failing(404), "asim/notes", SHA), []);
  await assert.rejects(listMigrationPaths(failing(403), "asim/notes", SHA), RepoReadError);
});
