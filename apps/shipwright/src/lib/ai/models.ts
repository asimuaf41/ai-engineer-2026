// One source of truth for the models Shipwright runs on (Day 16). The ids are in @repo/ai/models; the audit choice, prices and
// options are in audit-models-core.ts (pure, so it can be tested). Server only: it reads the API key.
// Never pass toolChoice "required" to these models: the provider silently turns it into "auto".
import "server-only";
import { createAuditModel } from "@repo/ai/audit-model";
import { MODELS } from "@repo/ai/models";
import { env } from "@/env";
import type { Area } from "@/lib/audit/catalog";
import { AUDIT_MODELS, auditProviderOptionsFor, costOfModel, modelKeyForArea, type AuditModelKey, type UsageLike } from "./audit-models-core";

export { AUDIT_MODELS };
export { AUDIT_MODEL_BY_AREA } from "./audit-models-core";
export type { AuditModelKey } from "./audit-models-core";

// The chat model (Day 7). Its id is MODELS.chat in @repo/ai/models; this is the same value, not a second copy.
export const CHAT_MODEL = MODELS.chat;

// The model one audit agent runs on: AUDIT_MODEL_BY_AREA, unless SHIPWRIGHT_AUDIT_MODEL is set (development only).
export const auditModelKeyFor = (area: Area): AuditModelKey => modelKeyForArea(area, env.SHIPWRIGHT_AUDIT_MODEL, process.env.NODE_ENV === "production");

// One audit model by key, with its own price and options. The app picks the key with auditModelKeyFor; the eval can name it.
export function auditModelSetup(key: AuditModelKey) {
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set. Check isAuditAIConfigured() first.");
  const chosen = AUDIT_MODELS[key];
  return {
    model: createAuditModel({ apiKey, model: key }),
    modelId: chosen.id,
    providerOptions: auditProviderOptionsFor(key),
    costOf: (usage: UsageLike): number => costOfModel(chosen, usage),
  };
}

// The model that writes fixes (Day 18). Same three choices and the same provider options as audits, picked on its own because a
// fix may deserve a stronger model than a scan. Haiku while building.
export const FIX_MODEL = AUDIT_MODELS[env.SHIPWRIGHT_FIX_MODEL ?? "haiku"];

export function fixModel() {
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set. Check isAuditAIConfigured() first.");
  return createAuditModel({ apiKey, model: FIX_MODEL.key });
}

export const fixProviderOptions = () => auditProviderOptionsFor(FIX_MODEL.key);
export const fixCostOf = (usage: UsageLike): number => costOfModel(FIX_MODEL, usage);
