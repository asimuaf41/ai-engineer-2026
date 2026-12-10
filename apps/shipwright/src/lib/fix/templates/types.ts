// What every template gets and gives back. Templates are pure: they read the migrations of the repo (already in memory) and return edits.
import type { RuleInputs } from "../../audit/rules/types.ts";
import type { FixEdit, FixNote, FixRisk } from "../types.ts";

export type TemplateFinding = {
  ruleId: string;
  symbol: string | null; // the table, the function or "table.column", as the rule named it
  path: string | null;
  fingerprint: string;
};

export type TemplateInput = {
  finding: TemplateFinding;
  migrations: RuleInputs; // only the migration files of the scanned commit
  newMigrationPath: string; // where the new file goes: supabase/migrations/<timestamp>_shipwright_<name>.sql
};

export type TemplateResult = {
  edits: FixEdit[];
  note: FixNote;
  risk: FixRisk;
  undoSql: string; // run this to undo the migration (reverting the pull request does not)
  resolves: string[]; // the fingerprints this fix should make disappear (the finding itself, and more for the index fix)
};

// null = "I can't apply this safely": the fix falls back to the AI plan. A template never guesses.
export type Template = (input: TemplateInput) => TemplateResult | null;
