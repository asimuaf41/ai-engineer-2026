import assert from "node:assert/strict";
import { test } from "node:test";
import { createCitationTracker, symbolAt, verifyCitation } from "./citations.ts";
import { WEBHOOK_QUOTE, goodDraft, repoOf, webhookRepo } from "./test-helpers.ts";

const repo = webhookRepo();
const context = { files: repo.files, chunksByPath: repo.chunksByPath };
const read = (request: { path: string; from: number; to: number }) => repo.deps.readLines({ orgId: "o", indexId: "i", ...request });
const check = (evidence: Record<string, unknown>) => verifyCitation(goodDraft({ evidence: { ...goodDraft().evidence, ...evidence } }), context, read);

test("citation: the right quote on the right lines is accepted, with the symbol of the chunk", async () => {
  const result = await check({});
  assert.deepEqual(result, { ok: true, symbol: "POST", startLine: 7, endLine: 7 });
});

test("citation: a path that is not in the code map is refused", async () => {
  const result = await check({ path: "src/nope.ts" });
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.error : "", /not in the code map/);
});

test("citation: endLine before startLine is refused", async () => {
  const result = await check({ startLine: 9, endLine: 7 });
  assert.match(!result.ok ? result.error : "", /endLine \(7\) is before startLine \(9\)/);
});

test("citation: more than 80 lines is refused, exactly 80 more than startLine is fine", async () => {
  const tooLong = await check({ startLine: 1, endLine: 82 });
  assert.match(!tooLong.ok ? tooLong.error : "", /at most 80 lines/);
  const edge = await check({ startLine: 1, endLine: 81, quote: 'import { adminClient } from "@/lib/supabase-admin";' });
  assert.equal(edge.ok, true);
});

test("citation: whitespace does not matter (tabs, double spaces, line breaks)", async () => {
  const result = await check({ startLine: 6, endLine: 8, quote: "export async function POST(req: Request) {\n\t const event =   await req.json();" });
  assert.equal(result.ok, true);
});

test("citation: the quote may sit up to 3 lines outside the numbers, not more", async () => {
  assert.equal((await check({ startLine: 10, endLine: 10 })).ok, true); // line 7 is 3 above line 10
  assert.equal((await check({ startLine: 11, endLine: 11 })).ok, false); // 4 above
  assert.equal((await check({ startLine: 4, endLine: 4 })).ok, true); // 3 below
  assert.equal((await check({ startLine: 3, endLine: 3 })).ok, false); // 4 below
});

test("citation: a wrong quote says exactly what was wrong and how to fix it", async () => {
  const result = await check({ quote: "const event = await somethingElse();" });
  assert.equal(result.ok, false);
  const error = !result.ok ? result.error : "";
  assert.match(error, /quote not found in lines 7-7 of src\/app\/api\/stripe\/webhook\/route\.ts/);
  assert.match(error, /copy it from read_file output without the line numbers/);
});

test("citation: a quote that still has the line-number prefix is refused and the message says so", async () => {
  const result = await check({ quote: `   7| ${WEBHOOK_QUOTE}` });
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.error : "", /line-number prefix/);
});

test("citation: an empty quote is refused", async () => {
  assert.equal((await check({ quote: "   " })).ok, false);
});

test("citation: lines that are not stored are refused with a clear message", async () => {
  const result = await check({ startLine: 500, endLine: 501 });
  assert.match(!result.ok ? result.error : "", /No code is stored for lines 500-501/);
});

test("symbolAt: the smallest chunk that contains the line, null when there is none", () => {
  const chunks = [
    { path: "a.ts", symbol: "outer", startLine: 1, endLine: 100, content: "" },
    { path: "a.ts", symbol: "inner", startLine: 10, endLine: 20, content: "" },
  ];
  assert.equal(symbolAt(chunks, 15), "inner");
  assert.equal(symbolAt(chunks, 50), "outer");
  assert.equal(symbolAt(chunks, 500), null);
  assert.equal(symbolAt(undefined, 1), null);
});

test("tracker: the second failure for the same rule and file drops the draft (once)", () => {
  const tracker = createCitationTracker();
  assert.equal(tracker.isDropped("r", "a.ts"), false);
  assert.equal(tracker.fail("r", "a.ts"), false);
  assert.equal(tracker.isDropped("r", "a.ts"), false);
  assert.equal(tracker.fail("r", "a.ts"), true);
  assert.equal(tracker.isDropped("r", "a.ts"), true);
  assert.equal(tracker.fail("r", "a.ts"), false); // later attempts do not drop it again
});

test("tracker: another rule or another file is counted apart", () => {
  const tracker = createCitationTracker();
  tracker.fail("r1", "a.ts");
  assert.equal(tracker.fail("r2", "a.ts"), false);
  assert.equal(tracker.fail("r1", "b.ts"), false);
  assert.equal(tracker.isDropped("r1", "a.ts"), false);
});

test("citation: the lines are corrected to where the quote really is (symbol too), and a multi-line quote gets its own last line", async () => {
  const off = await check({ startLine: 9, endLine: 9 });
  assert.deepEqual(off, { ok: true, symbol: "POST", startLine: 7, endLine: 7 });
  const two = await check({ startLine: 6, endLine: 6, quote: "export async function POST(req: Request) {\n  const event = await req.json();" });
  assert.deepEqual(two, { ok: true, symbol: "POST", startLine: 6, endLine: 7 });
});

test("citation: when the first line of the quote appears twice, the one closest to the given lines wins", async () => {
  const twice = repoOf({ path: "src/lib/t.ts", kind: "lib", text: "return value;\nconst a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\nreturn value;", symbol: "t" });
  const read = (request: { path: string; from: number; to: number }) => twice.deps.readLines({ orgId: "o", indexId: "i", ...request });
  const draft = goodDraft({ evidence: { path: "src/lib/t.ts", startLine: 4, endLine: 4, quote: "return value;" } });
  const result = await verifyCitation(draft, { files: twice.files, chunksByPath: twice.chunksByPath }, read);
  assert.deepEqual(result, { ok: true, symbol: "t", startLine: 6, endLine: 6 }); // line 6 is 2 away from 4, line 1 is 3 away
});
