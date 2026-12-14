// The whole fix pipeline except the I/O: template -> (read the files an edit changes) -> apply -> guard -> checks -> draft.
// makeFix (database + GitHub) and scripts/try-fix.ts (offline) both call this, so what the script shows is what the button does.
// Pure apart from the `readOriginals` callback it is given. Nothing is written anywhere.
import type { RuleInputs } from "../audit/rules/types.ts";
import { applyEdits, isApplyError } from "./apply.ts";
import { runFixChecks } from "./checks.ts";
import { guardEdits, refusePath } from "./guard.ts";
import { nextMigrationPath } from "./migration-name.ts";
import { TEMPLATE_GAVE_UP } from "./plan.ts";
import { TEMPLATES, templateSlug, type TemplateFinding } from "./templates/index.ts";
import type { FixChecks, FixDraft, FixNote } from "./types.ts";

const MAX_MESSAGE = 500;
const clip = (text: string) => text.slice(0, MAX_MESSAGE);

export type BuildFixInput = {
  finding: TemplateFinding;
  migrations: RuleInputs; // the migration files of the scanned commit (files + chunks)
  knownEnvVars: ReadonlySet<string>;
  existingPaths: ReadonlySet<string>; // every file of the scanned commit: a "create" must not overwrite one
  baseSha: string;
  now: Date;
  // Reads the files an edit CHANGES (never the ones it creates). Only called when there are any.
  readOriginals: (paths: string[]) => Promise<Map<string, string>>;
  // Tells the caller which part is starting (display only: the progress card). Never changes the result.
  onStage?: (stage: "write" | "check") => Promise<void>;
};

export type BuildFixResult = { ok: true; draft: FixDraft } | { ok: false; message: string };

const stop = (message: string): BuildFixResult => ({ ok: false, message: clip(message) });

export async function buildFix(input: BuildFixInput): Promise<BuildFixResult> {
  const template = TEMPLATES[input.finding.ruleId];
  if (!template) return stop("We don't have a recipe for this one. Ask an expert.");

  await input.onStage?.("write");
  const migrationPaths = input.migrations.files.filter((file) => file.kind === "migration").map((file) => file.path);
  const made = template({
    finding: input.finding,
    migrations: input.migrations,
    newMigrationPath: nextMigrationPath(migrationPaths, input.now, templateSlug(input.finding.ruleId, input.finding.symbol)),
  });
  if (made === null) return stop(TEMPLATE_GAVE_UP);

  const clash = made.edits.find((edit) => edit.kind === "create" && input.existingPaths.has(edit.path));
  if (clash) return stop(`We can't add "${clash.path}": a file with that name already exists.`);

  const toRead = made.edits.filter((edit) => edit.kind === "replace").map((edit) => edit.path);
  const unsafe = toRead.map((path) => refusePath(path)).find((reason) => reason !== null);
  if (unsafe) return stop(unsafe);
  const original = toRead.length === 0 ? new Map<string, string>() : await input.readOriginals(toRead);

  const applied = applyEdits(original, made.edits);
  if (isApplyError(applied)) return stop(applied.error);

  const guard = guardEdits(made.edits, { files: original, migrationPaths, knownEnvVars: input.knownEnvVars, changedLines: applied.stats.linesAdded + applied.stats.linesRemoved });
  if (guard.refusals.length > 0) return stop(`We stopped this fix to keep your code safe. ${guard.refusals.join(" ")}`);

  await input.onStage?.("check");
  const result = runFixChecks({ edits: made.edits, original, ruleInputs: input.migrations, resolves: made.resolves });
  if (!result.applies || !result.parses || result.ruleRerun === "still_there") {
    return stop(`We made a fix, but our own checks did not pass, so we are not showing it to you. ${result.problems.join(" ")}`);
  }

  const checks: FixChecks = { applies: result.applies, parses: result.parses, ruleRerun: result.ruleRerun, flags: guard.flags };
  const note: FixNote = { ...made.note, setupSteps: [...new Set([...made.note.setupSteps, ...guard.setupSteps])], undoSql: made.undoSql };
  return {
    ok: true,
    draft: {
      baseSha: input.baseSha,
      edits: made.edits,
      diff: applied.diff,
      filesChanged: applied.stats.filesChanged,
      linesAdded: applied.stats.linesAdded,
      linesRemoved: applied.stats.linesRemoved,
      note,
      risk: made.risk,
      checks,
      promptVersion: "template@1",
    },
  };
}
