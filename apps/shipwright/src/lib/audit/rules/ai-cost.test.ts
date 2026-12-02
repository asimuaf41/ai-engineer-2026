import assert from "node:assert/strict";
import { test } from "node:test";
import { runRules } from "./index.ts";
import { inputsOf } from "./test-inputs.ts";

const run = (text: string, symbol: string | null = "POST", path = "src/app/api/ask/route.ts") => runRules(inputsOf({ path, kind: "route", text, symbol, imports: ["ai"] })).filter((f) => f.rule_id === "ai.no_max_tokens");

const calls = [
  "await openai.chat.completions.create({ model: m, messages });",
  "await openai.responses.create({ model: m, input });",
  "await anthropic.messages.create({ model: m, messages });",
  "await generateText({ model, prompt });",
  "const result = streamText({ model, prompt, abortSignal: req.signal });",
  "await generateObject({ model, schema, prompt });",
];

for (const call of calls) {
  test(`ai: ${call.split("(")[0]?.replace(/^(await |const result = )/, "")} without a limit is flagged`, () => {
    const [finding, ...rest] = run(`export async function POST() {\n  ${call}\n}`);
    assert.equal(rest.length, 0);
    assert.equal(finding?.symbol, "POST");
    assert.equal(finding?.severity, "medium");
    assert.equal(finding?.line, 2);
    assert.match(finding?.evidence.data.quote as string, /\(/);
  });
}

test("ai: every kind of token limit makes the call safe", () => {
  for (const limit of ["max_tokens: 500", "max_completion_tokens: 500", "max_output_tokens: 500", "maxOutputTokens: 500", "maxTokens: 500"]) {
    assert.deepEqual(run(`await generateText({ model, prompt, ${limit} });`), [], limit);
  }
});

test("ai: a generateText with maxOutputTokens is not flagged, even across several lines", () => {
  assert.deepEqual(run("const r = await generateText({\n  model,\n  prompt,\n  maxOutputTokens: 400,\n});"), []);
});

test("ai: only mentioning a call is not a call (import, comment, type, a helper's own definition)", () => {
  assert.deepEqual(run('import { generateText, streamText } from "ai";', "imports"), []);
  assert.deepEqual(run("// we could call generateText({ model }) here\n/* openai.chat.completions.create({}) */\nconst x = 1;"), []);
  assert.deepEqual(run("export type Fn = typeof generateText;", "Fn"), []);
  assert.deepEqual(run("export async function generateText(options: Options) { return options; }", "generateText"), []);
});

test("ai: a limit that is only written in a comment does not count", () => {
  assert.equal(run("// TODO set maxOutputTokens\nawait generateText({ model, prompt });").length, 1);
});

test("ai: two chunks with a call give two findings, the symbol is the chunk's symbol", () => {
  const inputs = inputsOf({ path: "src/lib/a.ts", text: "x", imports: ["ai"] });
  inputs.chunksByPath.set("src/lib/a.ts", [
    { path: "src/lib/a.ts", symbol: "first", startLine: 1, endLine: 3, content: "export async function first() {\n  return generateText({ model });\n}" },
    { path: "src/lib/a.ts", symbol: "second", startLine: 5, endLine: 7, content: "export async function second() {\n  return streamText({ model, abortSignal: req.signal });\n}" },
  ]);
  const findings = runRules(inputs).filter((f) => f.rule_id === "ai.no_max_tokens");
  assert.deepEqual(findings.map((f) => [f.symbol, f.line]), [["first", 2], ["second", 6]]);
});

test("ai: a database call that looks like an AI call is not flagged (the file imports no AI package)", () => {
  const inputs = inputsOf({ path: "src/app/api/messages/route.ts", kind: "route", text: "await prisma.messages.create({ data: { text } });\nawait db.responses.create({ data });", symbol: "POST", imports: ["@prisma/client"] });
  assert.deepEqual(runRules(inputs), []);
});

test("ai: options that come from a variable or a spread are skipped (the limit may be there)", () => {
  assert.deepEqual(run("await generateText(options);"), []);
  assert.deepEqual(run("await generateText({ ...defaults, model, prompt });"), []);
  assert.deepEqual(run("await generateText();"), []);
});

test("ai: each call is judged on its own: a limited call does not hide an unlimited one next to it", () => {
  const findings = run("await generateText({ model, prompt, maxOutputTokens: 100 });\nawait generateText({ model, prompt: other });");
  assert.equal(findings.length, 1);
  assert.equal(findings[0]?.line, 2);
});

test("ai: a call that is not closed in this chunk is skipped (we cannot see all of it)", () => {
  assert.deepEqual(run("await generateText({\n  model,\n  prompt,"), []);
});

test("ai: a limit that sits deeper inside the options still counts", () => {
  assert.deepEqual(run("await generateText({ model, providerOptions: { x: { maxTokens: 50 } }, prompt });"), []);
});

test("ai: files that are not JavaScript or TypeScript are not scanned", () => {
  assert.deepEqual(run("generateText({ model })", null, "docs/notes.md"), []);
});
