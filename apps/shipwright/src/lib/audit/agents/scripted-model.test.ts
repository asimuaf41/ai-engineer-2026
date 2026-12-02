// createScriptedModel (packages/ai) gained doGenerate for the agent tests. Streaming must keep working for the Day 7 chat demo.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createScriptedModel, finish, reasoning, text, toolCall } from "@repo/ai/scripted-model";

const options = { prompt: [] };
const script = () => [...reasoning("r", "Thinking it over."), ...text("t", "Hello there."), ...toolCall("c1", "read_file", { path: "a.ts" }), finish("tool-calls", { input: 100, cacheRead: 60, output: 10 })];

test("doGenerate: the same script comes back as one answer (reasoning, text, tool call, finish reason, usage)", async () => {
  const result = await createScriptedModel(script).doGenerate(options);
  assert.deepEqual(result.content, [
    { type: "reasoning", text: "Thinking it over." },
    { type: "text", text: "Hello there." },
    { type: "tool-call", toolCallId: "c1", toolName: "read_file", input: '{"path":"a.ts"}' },
  ]);
  assert.equal(result.finishReason.unified, "tool-calls");
  assert.deepEqual(result.usage, { inputTokens: { total: 100, noCache: 40, cacheRead: 60, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } });
  assert.deepEqual(result.warnings, []);
});

test("doGenerate: an error part in the script throws, so a failing API can be played", async () => {
  const model = createScriptedModel(() => [{ type: "error", error: new Error("boom") }]);
  await assert.rejects(async () => model.doGenerate(options), /boom/);
});

test("doStream: still streams the script", async () => {
  const { stream } = await createScriptedModel(script, { chunkDelayInMs: 0 }).doStream(options);
  const types: string[] = [];
  for await (const part of stream) types.push(part.type);
  assert.ok(types.includes("text-delta") && types.includes("tool-call") && types.at(-1) === "finish");
});

test("finish(): the old two-argument-free form still works", () => {
  const part = finish("stop");
  assert.equal(part.type === "finish" ? part.usage.inputTokens.total : -1, 0);
});
