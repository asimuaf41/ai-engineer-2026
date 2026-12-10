import assert from "node:assert/strict";
import test from "node:test";
import { applyEdits, isApplyError } from "./apply.ts";
import { diffSummary, parseDiff, showHidden } from "./diff-parse.ts";

// The diffs are made by the same code that makes the real ones.
function diffOf(files: Record<string, string>, edits: Parameters<typeof applyEdits>[1]): string {
  const result = applyEdits(new Map(Object.entries(files)), edits);
  assert.ok(!isApplyError(result));
  return result.diff;
}

test("a new file: label, line numbers and counts", () => {
  const files = parseDiff(diffOf({}, [{ path: "supabase/migrations/1_x.sql", kind: "create", replace: "a;\nb;\nc;\n" }]));
  assert.ok(files);
  assert.equal(files.length, 1);
  assert.deepEqual([files[0]?.path, files[0]?.isNew, files[0]?.added, files[0]?.removed], ["supabase/migrations/1_x.sql", true, 3, 0]);
  assert.deepEqual(files[0]?.hunks[0]?.map((line) => [line.kind, line.oldNo, line.newNo, line.text]), [["add", null, 1, "a;"], ["add", null, 2, "b;"], ["add", null, 3, "c;"]]);
  assert.equal(diffSummary(files), "3 lines added in 1 new file");
});

test("two files, one changed and one new", () => {
  const files = parseDiff(
    diffOf({ "src/a.ts": "one\ntwo\nthree\n" }, [
      { path: "src/a.ts", kind: "replace", find: "two", replace: "TWO" },
      { path: "src/b.ts", kind: "create", replace: "new\n" },
    ]),
  );
  assert.ok(files);
  assert.deepEqual(files.map((file) => [file.path, file.isNew, file.added, file.removed]), [["src/a.ts", false, 1, 1], ["src/b.ts", true, 1, 0]]);
  assert.deepEqual(files[0]?.hunks[0]?.map((line) => [line.kind, line.oldNo, line.newNo]), [["context", 1, 1], ["del", 2, null], ["add", null, 2], ["context", 3, 3]]);
  assert.equal(diffSummary(files), "2 lines added and 1 removed in 2 files");
});

test("a line with <script> stays exactly the text it is", () => {
  const line = `const x = "<script>alert(1)</script>"; // </code></pre>`;
  const files = parseDiff(diffOf({}, [{ path: "x.ts", kind: "create", replace: `${line}\n` }]));
  assert.equal(files?.[0]?.hunks[0]?.[0]?.text, line);
});

test("a removed SQL comment is content, not a file header", () => {
  const files = parseDiff(diffOf({ "q.sql": "-- old comment\n++ odd\nselect 1;\n" }, [{ path: "q.sql", kind: "replace", find: "-- old comment\n++ odd", replace: "-- new comment" }]));
  assert.ok(files);
  assert.equal(files.length, 1);
  assert.deepEqual(files[0]?.hunks[0]?.filter((line) => line.kind === "del").map((line) => line.text), ["-- old comment", "++ odd"]);
});

test("hidden characters are shown, and a missing last newline is said", () => {
  const files = parseDiff(diffOf({}, [{ path: "x.ts", kind: "create", replace: "const a = 1; \u202e// hi" }]));
  assert.equal(files?.[0]?.hunks[0]?.[0]?.text, "const a = 1; ⟨U+202E⟩// hi");
  assert.equal(files?.[0]?.hunks[0]?.[1]?.kind, "note");
});

test("anything it does not fully understand gives null, so the page shows the whole text", () => {
  const good = diffOf({}, [{ path: "x.ts", kind: "create", replace: "a\nb\n" }]);
  assert.equal(parseDiff(good.slice(0, good.lastIndexOf("+b"))), null); // cut off
  assert.equal(parseDiff(`${good}+extra line outside any hunk\n`), null);
  assert.equal(parseDiff("just some words"), null);
  assert.equal(parseDiff(""), null);
});

test("a change of line endings is visible", () => {
  const files = parseDiff(diffOf({ "x.ts": "a\r\n" }, [{ path: "x.ts", kind: "replace", find: "a\r\n", replace: "a\n" }]));
  const changed = files?.[0]?.hunks[0]?.filter((line) => line.kind !== "context").map((line) => line.text);
  assert.deepEqual(changed, ["a⟨U+000D⟩", "a"]);
});

test("every kind of invisible character is marked, and a tab is not", () => {
  for (const code of [0x061c, 0x034f, 0x115f, 0x3164, 0x180e, 0x2065, 0x206a, 0xfe0f, 0xe0041, 0x200b, 0x2028]) {
    const label = `⟨U+${code.toString(16).toUpperCase().padStart(4, "0")}⟩`;
    assert.equal(showHidden(`a${String.fromCodePoint(code)}b`), `a${label}b`, label);
  }
  assert.equal(showHidden("\tconst café = 1;"), "\tconst café = 1;");
});

test("forms we do not write are not guessed: quoted names, deletions, renames, extra text", () => {
  const patch = (oldName: string, newName: string, tail = "") => `--- ${oldName}\n+++ ${newName}\n@@ -1 +1 @@${tail}\n-a\n+b\n`;
  assert.ok(parseDiff(patch("a/x.ts", "b/x.ts")));
  for (const diff of [patch('"a/caf\\303\\251.ts"', '"b/caf\\303\\251.ts"'), patch("a/x.ts", "/dev/null"), patch("a/x.ts", "b/y.ts"), patch("a/x.ts", "b/x.ts", " function f()"), `Index: other.ts\n${patch("a/x.ts", "b/x.ts")}`, `${patch("a/x.ts", "b/x.ts")}\\ something else\n`]) {
    assert.equal(parseDiff(diff), null, diff);
  }
});
