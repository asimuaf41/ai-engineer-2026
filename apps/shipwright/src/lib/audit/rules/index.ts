// runRules: every deterministic finding for one code index. Pure: no I/O, no AI. Call it with what loadAuditInputs returned.
//
// Rules that run: secrets.committed, secrets.public_prefix, secrets.service_key_client, rls.disabled, rls.policy_always_true,
// rls.user_metadata_in_policy, rls.definer_no_search_path, perf.missing_fk_index, ai.no_max_tokens.
// Every finding has detector "rule", confidence "high", and area and severity from the catalog.
import type { Finding } from "../schema.ts";
import { aiCostFindings } from "./ai-cost.ts";
import { perfFindings } from "./perf-sql.ts";
import { rlsFindings } from "./rls-sql.ts";
import { secretFindings } from "./secrets.ts";
import { buildSqlModel } from "./sql-model.ts";
import type { RuleInputs } from "./types.ts";

export type { RuleInputs } from "./types.ts";

export function runRules(inputs: RuleInputs): Finding[] {
  const model = buildSqlModel(inputs);
  const all = [...secretFindings(inputs), ...rlsFindings(model), ...perfFindings(model), ...aiCostFindings(inputs)];

  all.sort((a, b) => a.file_path.localeCompare(b.file_path) || a.line - b.line || a.rule_id.localeCompare(b.rule_id) || (a.symbol ?? "").localeCompare(b.symbol ?? ""));

  // One finding per fingerprint (rule + file + symbol). Two with the same one in a single save would make the database refuse the batch.
  const seen = new Set<string>();
  return all.filter((finding) => {
    if (seen.has(finding.fingerprint)) return false;
    seen.add(finding.fingerprint);
    return true;
  });
}
