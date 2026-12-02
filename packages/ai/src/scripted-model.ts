// A fake model that plays a script instead of calling Claude.
// Use it for UI work, demos and tests without an API key.
// streamText treats it like Claude, and real tools still run.
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4FinishReason,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from "@ai-sdk/provider";
import { simulateReadableStream } from "ai";

export type ScriptPart = LanguageModelV4StreamPart;
export type Script = (options: LanguageModelV4CallOptions) => ScriptPart[];

// The same script, answered in one piece (for generateText and agent loops) instead of as a stream.
function generateFromScript(parts: ScriptPart[]): LanguageModelV4GenerateResult {
  const content: LanguageModelV4Content[] = [];
  const texts = new Map<string, string>();
  const reasonings = new Map<string, string>();
  let finishReason: LanguageModelV4FinishReason = { unified: "stop", raw: "stop" };
  let usage = emptyUsage();
  for (const part of parts) {
    switch (part.type) {
      case "text-start":
        texts.set(part.id, "");
        break;
      case "text-delta":
        texts.set(part.id, (texts.get(part.id) ?? "") + part.delta);
        break;
      case "text-end":
        content.push({ type: "text", text: texts.get(part.id) ?? "" });
        break;
      case "reasoning-start":
        reasonings.set(part.id, "");
        break;
      case "reasoning-delta":
        reasonings.set(part.id, (reasonings.get(part.id) ?? "") + part.delta);
        break;
      case "reasoning-end":
        content.push({ type: "reasoning", text: reasonings.get(part.id) ?? "" });
        break;
      case "tool-call":
        content.push(part);
        break;
      case "finish":
        finishReason = part.finishReason;
        usage = part.usage;
        break;
      case "error":
        throw part.error instanceof Error ? part.error : new Error(String(part.error));
      default:
        break; // input deltas, stream-start and the rest only matter when streaming
    }
  }
  return { content, finishReason, usage, warnings: [] };
}

export function createScriptedModel(
  script: Script,
  { chunkDelayInMs = 30 }: { chunkDelayInMs?: number } = {},
): LanguageModelV4 {
  return {
    specificationVersion: "v4",
    provider: "scripted",
    modelId: "scripted-demo",
    supportedUrls: {},
    doGenerate: async (options) => generateFromScript(script(options)),
    doStream: async (options) => ({
      stream: simulateReadableStream({
        chunks: script(options),
        initialDelayInMs: 400,
        chunkDelayInMs,
      }),
    }),
  };
}

const WORDS = /\S+\s*|\s+/g;

export function reasoning(id: string, value: string): ScriptPart[] {
  return [
    { type: "reasoning-start", id },
    ...(value.match(WORDS) ?? []).map((delta) => ({ type: "reasoning-delta" as const, id, delta })),
    { type: "reasoning-end", id },
  ];
}

export function text(id: string, value: string): ScriptPart[] {
  return [
    { type: "text-start", id },
    ...(value.match(WORDS) ?? []).map((delta) => ({ type: "text-delta" as const, id, delta })),
    { type: "text-end", id },
  ];
}

export function toolCall(toolCallId: string, toolName: string, input: unknown): ScriptPart[] {
  const json = JSON.stringify(input);
  const pieces = json.match(/[\s\S]{1,8}/g) ?? [];
  return [
    { type: "tool-input-start", id: toolCallId, toolName },
    ...pieces.map((delta) => ({ type: "tool-input-delta" as const, id: toolCallId, delta })),
    { type: "tool-input-end", id: toolCallId },
    { type: "tool-call", toolCallId, toolName, input: json },
  ];
}

function emptyUsage(): LanguageModelV4Usage {
  return {
    inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 0, text: 0, reasoning: 0 },
  };
}

// The end of a scripted answer. `usage` is optional (tests that check cost give numbers; input = plain + cache read + cache write).
export function finish(
  reason: LanguageModelV4FinishReason["unified"],
  usage: { input?: number; cacheRead?: number; cacheWrite?: number; output?: number } = {},
): ScriptPart {
  const cacheRead = usage.cacheRead ?? 0;
  const cacheWrite = usage.cacheWrite ?? 0;
  const total = usage.input ?? 0;
  const output = usage.output ?? 0;
  return {
    type: "finish",
    finishReason: { unified: reason, raw: reason },
    usage: {
      inputTokens: { total, noCache: Math.max(0, total - cacheRead - cacheWrite), cacheRead, cacheWrite },
      outputTokens: { total: output, text: output, reasoning: 0 },
    },
  };
}
