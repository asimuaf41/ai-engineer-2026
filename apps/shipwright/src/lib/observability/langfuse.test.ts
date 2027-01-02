// The privacy proof, offline: real agent code, the real Langfuse processor and AI SDK integration, a scripted model, and the
// spans kept in memory instead of being sent. Secret markers are planted everywhere code could appear.
import assert from "node:assert/strict";
import { test } from "node:test";
import { trace as otel } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-node";
import { createScriptedModel, finish, text, toolCall, type ScriptPart } from "@repo/ai/scripted-model";
import { generateText, streamText } from "ai";
import { AUDIT_MODELS, costOfModel } from "../ai/audit-models-core.ts";
import { inputsFor, repoOf, securityConfig } from "../audit/agents/test-helpers.ts";
import { runSpecialist } from "../audit/agents/run-specialist.ts";
import { flushTraces, withTraceName } from "./flush.ts";
import { startTracing, traceAgent } from "./langfuse.ts";
import { aiTelemetry } from "./telemetry.ts";

const trace = { area: "security", scanId: "scan-1", orgId: "org-1", appId: "app-1", modelKey: "haiku", isEval: false, attempt: 1, promptVersion: "security@1" };

test("without tracing, the agent just runs, once, and no trace id is saved", async () => {
  let runs = 0;
  const saved: string[] = [];
  assert.equal(await traceAgent(trace, async (id) => saved.push(id), async () => ++runs), 1);
  assert.deepEqual([runs, saved.length], [1, 0]);
});

const exporter = new InMemorySpanExporter();

function agent(isEval: boolean, turns: ScriptPart[][]) {
  const repo = repoOf({ path: "src/a.ts", kind: "route", text: "const MARKER_CODE = 1;", symbol: "a" });
  let turn = 0;
  const config = securityConfig();
  return traceAgent({ ...trace, isEval }, async (id) => saved.push(id), () =>
    runSpecialist({ ...config, prompt: { ...config.prompt, text: "MARKER_PROMPT" } }, inputsFor(repo), {
      model: createScriptedModel(() => turns[turn++] ?? [finish("stop")]),
      modelId: "test-model",
      providerOptions: {} as never,
      costOf: (usage) => costOfModel(AUDIT_MODELS.haiku, usage),
      deps: {
        ...repo.deps,
        searchCode: async () => {
          throw new Error("MARKER_TOOL_ERROR");
        },
      },
      isEval,
    }),
  );
}
const saved: string[] = [];

const turns = (): ScriptPart[][] => [
  [...text("t1", "MARKER_ANSWER"), ...toolCall("c1", "search_code", { query: "MARKER_TOOL_INPUT" }), finish("tool-calls")],
  [...toolCall("c2", "read_file", { path: "src/a.ts" }), finish("tool-calls")], // its result holds MARKER_CODE
  [{ type: "error", error: new Error("MARKER_API_ERROR: const secret = 1") }],
];

const everything = () =>
  JSON.stringify(exporter.getFinishedSpans().map((span) => ({ name: span.name, attributes: span.attributes, events: span.events, status: span.status })));

test("a customer's audit: no prompt, code, tool data, answer or error text reaches a span", async () => {
  assert.equal(startTracing({ publicKey: "pk", secretKey: "sk", baseUrl: "http://127.0.0.1:1", environment: "test", exporter }), true);
  await agent(false, turns()).catch(() => {}); // the scripted API error may surface as a throw: the spans are what matter
  await flushTraces();
  const spans = everything();
  assert.ok(exporter.getFinishedSpans().length >= 3, "the run was traced");
  assert.ok(spans.includes("audit.security"), "the trace is named");
  assert.deepEqual(spans.match(/MARKER_\w+/g) ?? [], []);
  assert.match(saved[0] ?? "", /^[0-9a-f]{32}$/);
});

// The control: the same run as an eval does record, so the empty result above is the privacy rule and not a broken test.
test("an eval run keeps the prompt and the answer, and still no error text", async () => {
  exporter.reset();
  await agent(true, turns()).catch(() => {});
  await flushTraces();
  const spans = everything();
  assert.ok(spans.includes("MARKER_PROMPT") && spans.includes("MARKER_ANSWER"));
  assert.ok(exporter.getFinishedSpans().every((span) => span.events.length === 0 && span.status.message === undefined));
});

test("a key or an email typed into the chat is masked in the exported spans", async () => {
  exporter.reset();
  const key = `sk_live_${"A1b2C3d4".repeat(2)}`;
  await generateText({
    telemetry: aiTelemetry({ functionId: "chat.ask", kind: "chat" }),
    model: createScriptedModel(() => [...text("t", `You wrote ${key}`), finish("stop")]),
    instructions: "Help.",
    prompt: `my key is ${key}, mail jane@example.com`,
  });
  await flushTraces();
  const spans = everything();
  assert.ok(spans.includes("[secret]") && spans.includes("[email]"), "the chat is recorded, masked");
  assert.ok(!spans.includes(key) && !spans.includes("jane@example.com"));
});

test("an agent gets its own trace, even inside another span", async () => {
  saved.length = 0;
  await otel.getTracer("test").startActiveSpan("request", async (outer) => {
    await traceAgent(trace, async (id) => saved.push(id), async () => 1);
    assert.notEqual(saved[0], outer.spanContext().traceId);
    outer.end();
  });
  assert.match(saved[0] ?? "", /^[0-9a-f]{32}$/);
});

test("a chat or fix run is named after its function, not its model, even inside another span", async () => {
  exporter.reset();
  await otel.getTracer("test").startActiveSpan("request", async (outer) => {
    const stream = withTraceName("chat.ask", () =>
      streamText({
        telemetry: aiTelemetry({ functionId: "chat.ask", kind: "chat" }),
        model: createScriptedModel(() => [...text("t", "hello"), finish("stop")]),
        prompt: "hi",
      }),
    );
    assert.equal(await stream.text, "hello");
    outer.end();
    await flushTraces();
    const spans = exporter.getFinishedSpans().filter((span) => span.name !== "request");
    assert.ok(spans.length >= 2);
    assert.ok(spans.every((span) => span.attributes["langfuse.trace.name"] === "chat.ask"));
    assert.ok(spans.every((span) => span.spanContext().traceId !== outer.spanContext().traceId));
  });
});
