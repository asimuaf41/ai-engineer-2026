import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEdits, isApplyError } from "./apply.ts";

const files = new Map([
  ["src/a.ts", "const a = 1;\nconst b = 2;\nconst b2 = 2;\n"],
  ["src/dup.ts", "x\nx\n"],
]);

test("apply replace: one match changes the file and makes a diff", () => {
  const result = applyEdits(files, [{ path: "src/a.ts", kind: "replace", find: "const a = 1;", replace: "const a = 10;" }]);
  assert.ok(!isApplyError(result));
  if (isApplyError(result)) return;
  assert.equal(result.files.get("src/a.ts"), "const a = 10;\nconst b = 2;\nconst b2 = 2;\n");
  assert.match(result.diff, /^-const a = 1;$/m);
  assert.match(result.diff, /^\+const a = 10;$/m);
  assert.deepEqual(result.stats, { filesChanged: 1, linesAdded: 1, linesRemoved: 1 });
  assert.equal(files.get("src/a.ts")?.startsWith("const a = 1;"), true, "the input map is not changed");
});

test("apply replace: 0 matches is an error that names the file", () => {
  const result = applyEdits(files, [{ path: "src/a.ts", kind: "replace", find: "nope", replace: "x" }]);
  assert.ok(isApplyError(result));
  if (isApplyError(result)) {
    assert.match(result.error, /src\/a\.ts/);
    assert.match(result.error, /0 times/);
  }
});

test("apply replace: 2 matches is an error that names the file", () => {
  const result = applyEdits(files, [{ path: "src/dup.ts", kind: "replace", find: "x", replace: "y" }]);
  assert.ok(isApplyError(result));
  if (isApplyError(result)) {
    assert.match(result.error, /src\/dup\.ts/);
    assert.match(result.error, /2 times/);
  }
});

test("apply replace: a file we could not read is an error", () => {
  const result = applyEdits(files, [{ path: "src/missing.ts", kind: "replace", find: "x", replace: "y" }]);
  assert.ok(isApplyError(result));
});

test("apply create: a new path makes a 'new file' diff from /dev/null", () => {
  const result = applyEdits(files, [{ path: "supabase/migrations/20261206000000_shipwright_x.sql", kind: "create", replace: "select 1;\n" }]);
  assert.ok(!isApplyError(result));
  if (isApplyError(result)) return;
  assert.match(result.diff, /--- \/dev\/null/);
  assert.match(result.diff, /\+\+\+ b\/supabase\/migrations\/20261206000000_shipwright_x\.sql/);
  assert.deepEqual(result.stats, { filesChanged: 1, linesAdded: 1, linesRemoved: 0 });
});

test("apply create: an existing path is an error", () => {
  const result = applyEdits(files, [{ path: "src/a.ts", kind: "create", replace: "x" }]);
  assert.ok(isApplyError(result));
  if (isApplyError(result)) assert.match(result.error, /already exists/);
});

test("apply: a replacement with $ characters is used as plain text", () => {
  const result = applyEdits(files, [{ path: "src/a.ts", kind: "replace", find: "const a = 1;", replace: "const a = '$&$1';" }]);
  assert.ok(!isApplyError(result));
  if (!isApplyError(result)) assert.match(result.files.get("src/a.ts") ?? "", /const a = '\$&\$1';/);
});

test("apply: an edit that changes nothing is an error", () => {
  const result = applyEdits(files, [{ path: "src/a.ts", kind: "replace", find: "const a = 1;", replace: "const a = 1;" }]);
  assert.ok(isApplyError(result));
});
