// Database rules about who may read and change rows (RLS = row level security). Pure. They read the SqlModel of all migrations.
import type { Finding } from "../schema.ts";
import { policyIsOpen, policyTrustsUserMetadata, type SqlModel } from "./sql-model.ts";
import { makeFinding, quoteOf } from "./text.ts";

const quote = (model: SqlModel, path: string, from: number, to: number) => quoteOf(model.lines.get(path) ?? new Map(), from, Math.min(to, from + 3));

export function rlsFindings(model: SqlModel): Finding[] {
  const findings: Finding[] = [];

  for (const table of model.tables.values()) {
    if (table.rls) continue;
    findings.push(
      makeFinding({
        ruleId: "rls.disabled",
        title: `Anyone can read or change everything in "${table.name}"`,
        summary: `The table "${table.name}" has no row-level protection. Your app's public key can then read, change or delete every row, so one visitor can see or wreck other people's data.`,
        fixHint: `Turn on row level security for "${table.name}" and add a policy that only lets each person reach their own rows.`,
        path: table.path,
        line: table.line,
        endLine: table.endLine,
        symbol: table.name,
        quote: quote(model, table.path, table.line, table.endLine),
        evidenceSummary: `"${table.name}" is created here and no migration turns row level security on for it`,
      }),
    );
  }

  for (const policy of model.policies) {
    if (policyIsOpen(policy)) {
      findings.push(
        makeFinding({
          ruleId: "rls.policy_always_true",
          title: `A rule lets everyone through on "${policy.table}"`,
          summary: `The access rule "${policy.name}" on "${policy.table}" is always true, so it never checks who is asking. Anyone with your app's public key is allowed in, as if the table had no protection at all.`,
          fixHint: `Replace "true" with a real check, for example that the row belongs to the signed-in user: (select auth.uid()) = user_id.`,
          path: policy.path,
          line: policy.line,
          endLine: policy.endLine,
          symbol: policy.table,
          quote: quote(model, policy.path, policy.line, policy.endLine),
          evidenceSummary: `Policy "${policy.name}" on "${policy.table}" allows everything (true)`,
        }),
      );
    }
    if (policyTrustsUserMetadata(policy)) {
      findings.push(
        makeFinding({
          ruleId: "rls.user_metadata_in_policy",
          title: `Access to "${policy.table}" depends on a field users can edit`,
          summary: `The access rule "${policy.name}" on "${policy.table}" trusts "user_metadata". Every signed-in user can change their own user_metadata, so anyone can give themselves the role the rule is looking for.`,
          fixHint: `Read the role from app_metadata (only your server can change it) or from your own roles table instead of user_metadata.`,
          path: policy.path,
          line: policy.line,
          endLine: policy.endLine,
          symbol: policy.table,
          quote: quote(model, policy.path, policy.line, policy.endLine),
          evidenceSummary: `Policy "${policy.name}" on "${policy.table}" reads user_metadata`,
        }),
      );
    }
  }

  for (const fn of model.unsafeDefiners.values()) {
    findings.push(
      makeFinding({
        ruleId: "rls.definer_no_search_path",
        title: `The function "${fn.name}" runs with extra powers and no safety setting`,
        summary: `"${fn.name}" runs with its owner's full rights (security definer) but does not pin where it looks up names (search_path). A user can trick it into using their own objects, and it then acts with powers they should not have.`,
        fixHint: `Add "set search_path = ''" to the function and write every table name with its schema, for example public.profiles.`,
        path: fn.path,
        line: fn.line,
        endLine: fn.endLine,
        symbol: fn.name,
        quote: quote(model, fn.path, fn.line, fn.endLine),
        evidenceSummary: `Function "${fn.name}" is security definer and has no "set search_path"`,
      }),
    );
  }

  return findings;
}
