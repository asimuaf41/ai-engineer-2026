// The ONLY file that imports @langfuse/*. Tracing is a side job: nothing here may break or slow down the product.
// It reads no settings itself (the caller passes them), so tests can load it.
import { LangfuseSpanProcessor } from "@langfuse/otel";
import { getActiveTraceId, propagateAttributes, startActiveObservation } from "@langfuse/tracing";
import { LangfuseVercelAiSdkIntegration } from "@langfuse/vercel-ai-sdk";
import { NodeTracerProvider, type ReadableSpan, type SpanExporter, type SpanProcessor } from "@opentelemetry/sdk-trace-node";
import { context, ROOT_CONTEXT } from "@opentelemetry/api";
import { registerTelemetry } from "ai";
import { setTraceFlusher, setTraceNamer } from "./flush.ts";
import { mask } from "./mask.ts";

const FLUSH_TIMEOUT_MS = 3_000;

export type TracingConfig = {
  publicKey: string;
  secretKey: string;
  baseUrl: string;
  environment: string;
  exporter?: SpanExporter; // tests only: keeps the spans in memory
};

// On globalThis: Next can load this module twice (the instrumentation bundle and a route bundle).
const holder = globalThis as { [key: symbol]: { environment: string } | undefined };
const KEY = Symbol.for("shipwright.traces.state");

// What Langfuse's own mask does not reach, done to every span just before it is exported:
//   - it only masks its own attributes, not the AI SDK's (prompts, answers, tool arguments are in "gen_ai.*");
//   - the AI SDK writes error MESSAGES and stack traces on spans even when nothing is recorded, and a provider or tool
//     error can quote a customer's code. They are removed.
function cleaned(next: SpanProcessor): SpanProcessor {
  return {
    onStart: (span, parent) => next.onStart(span, parent),
    onEnd: (span: ReadableSpan) => {
      for (const [key, value] of Object.entries(span.attributes)) span.attributes[key] = mask(value) as typeof value;
      span.events.splice(0, span.events.length);
      delete (span.status as { message?: string }).message;
      next.onEnd(span);
    },
    forceFlush: () => next.forceFlush(),
    shutdown: () => next.shutdown(),
  };
}

export function startTracing(config: TracingConfig): boolean {
  if (holder[KEY]) return true;
  try {
    const processor = new LangfuseSpanProcessor({
      publicKey: config.publicKey,
      secretKey: config.secretKey,
      baseUrl: config.baseUrl,
      environment: config.environment,
      exportMode: "immediate",
      mask: ({ data }) => mask(data),
      ...(config.exporter ? { exporter: config.exporter } : {}),
    });
    new NodeTracerProvider({ spanProcessors: [cleaned(processor)] }).register();
    registerTelemetry(new LangfuseVercelAiSdkIntegration());
    setTraceFlusher(async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // A Langfuse that does not answer must not hold a workflow step or the end of a request.
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, FLUSH_TIMEOUT_MS);
      });
      try {
        await Promise.race([processor.forceFlush(), late]);
      } finally {
        clearTimeout(timer);
      }
    });
    // Its own trace, not a child of the web request or workflow span around it.
    setTraceNamer((name, run) => context.with(ROOT_CONTEXT, () => propagateAttributes({ traceName: name }, run)));
    holder[KEY] = { environment: config.environment };
    return true;
  } catch (error) {
    console.warn(`[tracing] could not start: ${error instanceof Error ? error.name : "unknown"}`);
    return false;
  }
}

// Ids and names only. Never code, quotes, emails or tokens: these values are not masked.
export type AgentTrace = {
  area: string;
  scanId: string;
  orgId: string;
  appId: string;
  modelKey: string;
  isEval: boolean;
  attempt: number;
  promptVersion: string;
  evalRunId?: string;
};

// Runs one audit agent as one trace named "audit.<area>", grouped by scan, and hands its trace id to `saveTraceId`.
export async function traceAgent<T>(trace: AgentTrace, saveTraceId: (traceId: string) => Promise<unknown>, run: () => Promise<T>): Promise<T> {
  const state = holder[KEY];
  if (!state) return run();
  // The agent costs money: whatever tracing does, it runs exactly once.
  let running: Promise<T> | null = null;
  const once = () => (running ??= run());
  const name = `audit.${trace.area}`;
  try {
    return await context.with(ROOT_CONTEXT, () => propagateAttributes(
      {
        traceName: name,
        sessionId: trace.scanId,
        userId: trace.orgId,
        tags: [state.environment, trace.area, trace.modelKey, trace.isEval ? "eval" : "prod"],
        metadata: { appId: trace.appId, promptVersion: trace.promptVersion, attempt: String(trace.attempt), ...(trace.evalRunId ? { evalRunId: trace.evalRunId } : {}) },
        version: trace.promptVersion,
      },
      () =>
        // The parent span: without one there is no active trace to read the id from.
        startActiveObservation(name, async () => {
          const traceId = getActiveTraceId();
          try {
            return await once();
          } finally {
            if (traceId) {
              await saveTraceId(traceId).catch((error: unknown) => console.warn(`[tracing] could not save a trace id: ${error instanceof Error ? error.name : "unknown"} scan=${trace.scanId}`));
            }
          }
        }),
    ));
  } catch (error) {
    if (running) return running; // the agent's own result or error
    console.warn(`[tracing] could not trace an agent: ${error instanceof Error ? error.name : "unknown"}`);
    return once();
  }
}
