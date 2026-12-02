import type { AnthropicLanguageModelOptions } from "@ai-sdk/anthropic";
import type { AuditModelKey } from "./models";

// The provider options every audit call uses. Type-only import: this file has no runtime dependency, so a unit test can load it.
//  - effort "medium" + adaptive thinking: the model decides how hard to think; cacheControl lets the repeated part of a prompt be cached.
//  - Sonnet and Opus also ask for the server-side fallback ("default" = the provider's usual fallback), so a refusal on one model
//    is retried by the server. Haiku has no server-side fallback: a refusal just fails that agent.
//  - NEVER pass toolChoice "required" with these models: the provider silently turns it into "auto".
export function auditProviderOptionsFor(model: AuditModelKey) {
  return {
    anthropic: {
      effort: "medium",
      thinking: { type: "adaptive" },
      cacheControl: { type: "ephemeral" },
      ...(model === "haiku" ? {} : { fallbacks: "default", anthropicBeta: ["server-side-fallback-2026-07-01"] }),
    } satisfies AnthropicLanguageModelOptions,
  };
}
