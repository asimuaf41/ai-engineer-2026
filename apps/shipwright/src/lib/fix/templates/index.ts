// Which template makes the fix for which rule. A template returns null when it cannot apply safely (the AI plan takes over).
import { perfFkIndex } from "./perf-fk-index.ts";
import { rlsDefinerSearchPath } from "./rls-definer-search-path.ts";
import { rlsDisabled } from "./rls-disabled.ts";
import { rlsPolicyAlwaysTrue } from "./rls-policy-always-true.ts";
import type { Template } from "./types.ts";

export type { Template, TemplateFinding, TemplateInput, TemplateResult } from "./types.ts";

export const TEMPLATES: Readonly<Record<string, Template>> = {
  "rls.disabled": rlsDisabled,
  "rls.policy_always_true": rlsPolicyAlwaysTrue,
  "rls.definer_no_search_path": rlsDefinerSearchPath,
  "perf.missing_fk_index": perfFkIndex,
};

// The part of the new migration's name that says what it is for: "rls_disabled_profiles".
export function templateSlug(ruleId: string, symbol: string | null): string {
  return `${ruleId.replace(/\./g, "_")}${symbol ? `_${symbol.replace(/\./g, "_")}` : ""}`;
}
