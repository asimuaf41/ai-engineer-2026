export const MODELS = {
  default: "claude-sonnet-5-5",
  // Chat UIs need a fast first token.
  chat: "claude-sonnet-5-5",
} as const;

export type ModelKey = keyof typeof MODELS;
export type ModelId = (typeof MODELS)[ModelKey];

// The models the audit agents can run on (chosen with SHIPWRIGHT_AUDIT_MODEL in apps/shipwright). Prices and the choice live in
// apps/shipwright/src/lib/ai/audit-models-core.ts; the ids stay here so a model id exists in exactly one file.
export const AUDIT_MODEL_IDS = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-5",
  opus: "claude-opus-5-5",
} as const;

export type AuditModelKey = keyof typeof AUDIT_MODEL_IDS;
