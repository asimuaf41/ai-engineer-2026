// The five audit specialists, in one place. Each one is: an area, a prompt (with a version) and its limits.
// runSpecialist() does the work; this file only says WHO the specialists are. Pure: no I/O, so tests can import it.
// To change what an agent says or looks for, edit its prompt file and bump the version there ("rls@1" -> "rls@2").
import type { Area } from "../catalog.ts";
import { AI_COST_PROMPT } from "../prompts/ai-cost.ts";
import { PERFORMANCE_PROMPT } from "../prompts/performance.ts";
import { RLS_PROMPT } from "../prompts/rls.ts";
import { SECURITY_PROMPT } from "../prompts/security.ts";
import { SUPABASE_CONFIG_PROMPT } from "../prompts/supabase-config.ts";
import { DEFAULT_LIMITS, type SpecialistConfig } from "./types.ts";

type PromptFile = { version: string; text: string };

// Every specialist gets its own copy of the limits, so changing one agent's budget later can never change another's.
function specialist(area: Area, prompt: PromptFile): SpecialistConfig {
  return { area, prompt: { version: prompt.version, text: prompt.text }, limits: { ...DEFAULT_LIMITS } };
}

export const SPECIALISTS: Record<Area, SpecialistConfig> = {
  security: specialist("security", SECURITY_PROMPT),
  rls: specialist("rls", RLS_PROMPT),
  performance: specialist("performance", PERFORMANCE_PROMPT),
  ai_cost: specialist("ai_cost", AI_COST_PROMPT),
  supabase_config: specialist("supabase_config", SUPABASE_CONFIG_PROMPT),
};
