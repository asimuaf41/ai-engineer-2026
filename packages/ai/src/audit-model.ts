import { createAnthropic } from "@ai-sdk/anthropic";
import { AUDIT_MODEL_IDS, type AuditModelKey } from "./models";

// The model an audit agent runs on. Server only: the key is passed in by the caller (from env.ts) and never stored here.
export function createAuditModel({ apiKey, model }: { apiKey: string; model: AuditModelKey }) {
  return createAnthropic({ apiKey })(AUDIT_MODEL_IDS[model]);
}
