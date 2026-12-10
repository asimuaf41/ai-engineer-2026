// One source of truth for the models Shipwright runs on (Day 16). The ids are in @repo/ai/models; the audit choice, prices and
// options are in audit-models-core.ts (pure, so it can be tested). Server only: it reads the API key.
// Never pass toolChoice "required" to these models: the provider silently turns it into "auto".
import "server-only";
import { createAuditModel } from "@repo/ai/audit-model";
import { MODELS } from "@repo/ai/models";
import { env } from "@/env";
import { AUDIT_MODELS, auditProviderOptionsFor, costOfModel, type UsageLike } from "./audit-models-core";

export { AUDIT_MODELS };
export type { AuditModelKey } from "./audit-models-core";

// The chat model (Day 7). Its id is MODELS.chat in @repo/ai/models; this is the same value, not a second copy.
export const CHAT_MODEL = MODELS.chat;

// Haiku while building and testing; Day 22 picks the production model with evals.
export const AUDIT_MODEL = AUDIT_MODELS[env.SHIPWRIGHT_AUDIT_MODEL ?? "haiku"];

// The model an audit agent runs on.
export function auditModel() {
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set. Check isAuditAIConfigured() first.");
  return createAuditModel({ apiKey, model: AUDIT_MODEL.key });
}

export const auditProviderOptions = () => auditProviderOptionsFor(AUDIT_MODEL.key);

// Dollars for one call on the chosen audit model. Pass the `usage` the AI SDK returns.
export const costOf = (usage: UsageLike): number => costOfModel(AUDIT_MODEL, usage);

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
