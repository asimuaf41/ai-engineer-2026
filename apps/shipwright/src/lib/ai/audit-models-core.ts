// The audit models: which ones exist, what they cost, and how a call is priced. Pure (no settings, no server-only), so unit tests can load it.
// AUDIT_MODEL_BY_AREA below says which agent runs on which. The model ids are NOT written here: they live in @repo/ai/models (one file for all ids).
// Prices: Anthropic's pricing page, 2026-11-27, USD per 1M tokens. Cache write = the 5-minute price (cacheControl "ephemeral").
import { auditProviderOptionsFor } from "@repo/ai/audit-options";
import { AUDIT_MODEL_IDS, type AuditModelKey } from "@repo/ai/models";
import type { Area } from "../audit/catalog.ts";

export type { AuditModelKey };

type Prices = { usdPerMInput: number; usdPerMOutput: number; usdPerMCacheRead: number; usdPerMCacheWrite: number };

export type AuditModel = Prices & {
  key: AuditModelKey;
  id: (typeof AUDIT_MODEL_IDS)[AuditModelKey];
  // Haiku 5.5 only: a request whose TOTAL input (cache reads and writes included) is over this many tokens is priced higher.
  longPrompt?: Prices & { aboveInputTokens: number };
};

export const AUDIT_MODELS = {
  haiku: {
    key: "haiku",
    id: AUDIT_MODEL_IDS.haiku,
    usdPerMInput: 0.1,
    usdPerMOutput: 0.5,
    usdPerMCacheRead: 0.01,
    usdPerMCacheWrite: 0.125,
    longPrompt: { aboveInputTokens: 100_000, usdPerMInput: 0.5, usdPerMOutput: 2.5, usdPerMCacheRead: 0.05, usdPerMCacheWrite: 0.625 },
  },
  sonnet: { key: "sonnet", id: AUDIT_MODEL_IDS.sonnet, usdPerMInput: 2, usdPerMOutput: 10, usdPerMCacheRead: 0.1, usdPerMCacheWrite: 2.5 },
  opus: { key: "opus", id: AUDIT_MODEL_IDS.opus, usdPerMInput: 4, usdPerMOutput: 20, usdPerMCacheRead: 0.2, usdPerMCacheWrite: 5 },
} as const satisfies Record<AuditModelKey, AuditModel>;

// Which model each audit agent runs on. Day 22 changes these one at a time, when the eval shows a better one is worth its price.
export const AUDIT_MODEL_BY_AREA: Record<Area, AuditModelKey> = {
  security: "haiku",
  rls: "haiku",
  performance: "haiku",
  ai_cost: "haiku",
  supabase_config: "haiku",
};

// SHIPWRIGHT_AUDIT_MODEL (`override`) puts EVERY area on one model while developing. Production ignores it.
export function modelKeyForArea(area: Area, override: AuditModelKey | undefined, isProduction: boolean): AuditModelKey {
  return (isProduction ? undefined : override) ?? AUDIT_MODEL_BY_AREA[area];
}

// What we read from the AI SDK's LanguageModelUsage (a LanguageModelUsage fits). inputTokens is the TOTAL, cache reads and writes included.
export type UsageLike = {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  inputTokenDetails?: { noCacheTokens?: number | undefined; cacheReadTokens?: number | undefined; cacheWriteTokens?: number | undefined } | undefined;
};

// Dollars for one model call. Cache reads and writes are priced apart from plain input; reasoning tokens are part of outputTokens.
export function costOfModel(model: AuditModel, usage: UsageLike): number {
  const details = usage.inputTokenDetails;
  const cacheRead = details?.cacheReadTokens ?? 0;
  const cacheWrite = details?.cacheWriteTokens ?? 0;
  const total = usage.inputTokens ?? (details?.noCacheTokens ?? 0) + cacheRead + cacheWrite;
  const plain = details?.noCacheTokens ?? Math.max(0, total - cacheRead - cacheWrite);
  const output = usage.outputTokens ?? 0;

  const price: Prices = model.longPrompt && total > model.longPrompt.aboveInputTokens ? model.longPrompt : model;
  const usd = (plain * price.usdPerMInput + cacheRead * price.usdPerMCacheRead + cacheWrite * price.usdPerMCacheWrite + output * price.usdPerMOutput) / 1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000; // 6 decimals hides floating-point noise
}

export { auditProviderOptionsFor };
