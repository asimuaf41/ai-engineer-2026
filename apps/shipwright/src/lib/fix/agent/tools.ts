// The tools of the fix agent. Pure: the repo reader and the search are passed in.
//
//  - READ ONLY, except propose_fix, and propose_fix only checks a patch in memory and answers. Nothing is saved, written or sent
//    anywhere while the agent runs; the caller saves the last proposal that passed.
//  - The organization, app and commit are inside the caller's functions. The model never sees or sends an id.
//  - read_file and every edit use the audited commit. search_code looks in the newest code index (usually the same commit).
//  - Repo text comes back inside <untrusted_code> tags with secrets masked. Edits apply to the REAL text, and a proposal whose
//    diff would show a secret is refused, because members of the workspace can read the saved diff.
//  - Words the model wrote are checked for links and keys before a person sees them. What is saved when a run is refused is OUR
//    sentence, never the model's path or text.
//  - Nothing here logs code, paths' contents or the note.
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import { strictInput, wrapUntrusted } from "../../audit/agents/tools.ts";
import type { RuleInputs } from "../../audit/rules/types.ts";
import { applyEdits, isApplyError, type ApplyStats } from "../apply.ts";
import { runFixChecks } from "../checks.ts";
import { guardEdits, refusePath } from "../guard.ts";
import type { FixChecks, FixEdit, FixNote, FixRisk } from "../types.ts";
import { aliasesOf, codeFlags, dependenciesOf, diffShowsSecret, hasLink, hasSecret, knownPackagesOf, looksLikeEnvFile, maskSecrets, sqlRules, unlistedImports } from "./safety.ts";

export const MAX_FILES_TO_READ = 6;
export const MAX_PROPOSALS = 3;
export const MAX_HITS = 5;
const MAX_SNIPPET_LINES = 25;
const MAX_READ_CHARS = 60_000;
const MAX_DIFF_CHARS = 200_000; // the database checks this too
const MAX_ENV_NAMES = 100;
const MAX_MANIFESTS = 5;
const TOOL_DOWN = "This tool is temporarily unavailable. Try a different approach, or call give_up.";
const MASK = "[REDACTED:";

export type FixSearchHit = { path: string; symbol: string | null; startLine: number; endLine: number; snippet: string };

// What the agent may know about the founder's repo.
export type FixRepo = {
  paths: ReadonlySet<string>; // every file of the code map
  envVars: readonly string[]; // names only
  rules: RuleInputs; // the code map and its chunks, for running the rules again on a patch
  readFile: (path: string) => Promise<string | null>; // the real text at the audited commit; null = not there
  searchCode: (query: string) => Promise<readonly FixSearchHit[]>;
};

export type AcceptedFix = { edits: FixEdit[]; diff: string; stats: ApplyStats; note: FixNote; risk: FixRisk; checks: FixChecks };

export type FixToolState = {
  accepted: AcceptedFix | null; // the last proposal that passed everything
  proposals: number;
  refused: number;
  lastReason: string | null; // OUR sentence about the newest refused proposal (safe to save and show)
  gaveUp: string | null;
  finished: boolean;
  filesRead: number;
  infraErrors: number;
};

const line = (max: number, what: string) => z.string().min(1).max(max).describe(what);

const ReadInput = z.object({ path: z.string().min(1).max(300).describe("The file path, exactly as the finding or search_code shows it.") });
const SearchInput = z.object({ query: z.string().min(2).max(200).describe("A name, a phrase or a question.") });
const EmptyInput = z.object({});
const ProposeInput = z.object({
  edits: z
    .array(
      z.object({
        path: line(300, "The file to change or create."),
        kind: z.enum(["replace", "create"]).describe("replace = swap 'find' for 'replace' in an existing file; create = a new file."),
        find: z.string().max(5_000).optional().describe("For replace: the exact text to swap out. It must be in the file once."),
        replace: z.string().max(20_000).describe("The new text (for create: the whole file)."),
      }),
    )
    .min(1)
    .max(4)
    .describe("1 to 4 edits."),
  note: z.object({
    whatWasWrong: line(400, "1-2 plain sentences."),
    whatWeChanged: line(400, "1-2 plain sentences."),
    risk: line(300, "One sentence: what could stop working."),
    howToTest: z.array(line(250, "One step.")).min(2).max(4).describe("2 to 4 steps."),
    howToUndo: line(300, "One sentence."),
    setupSteps: z.array(line(250, "One thing to do before merging.")).max(6).describe("Empty when there is nothing to set up."),
  }),
  risk: z.enum(["low", "medium", "high"]).describe("How risky the change is for the founder."),
});
const GiveUpInput = z.object({ reason: line(500, "One or two plain sentences for the founder.") });

// Invisible and direction-changing characters could make a sentence read differently from what it says.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
export const plainSentence = (text: string) => text.replace(HIDDEN, " ").replace(/ {2,}/g, " ").trim();

function cleanNote(note: z.output<typeof ProposeInput>["note"]): FixNote {
  return {
    whatWasWrong: plainSentence(note.whatWasWrong),
    whatWeChanged: plainSentence(note.whatWeChanged),
    risk: plainSentence(note.risk),
    howToTest: note.howToTest.map(plainSentence),
    howToUndo: plainSentence(note.howToUndo),
    setupSteps: note.setupSteps.map(plainSentence),
  };
}

function noteProblems(note: FixNote): string[] {
  const sentences = [note.whatWasWrong, note.whatWeChanged, note.risk, ...note.howToTest, note.howToUndo, ...note.setupSteps];
  const problems: string[] = [];
  if (sentences.some(hasSecret)) problems.push("The note contains a key or password. Leave it out.");
  if (sentences.some(hasLink)) problems.push("The note contains a web address or an email address. Describe where to click in words instead.");
  return problems;
}

// What the founder is told when every proposal was refused. Fixed sentences only.
const WHY = {
  path: "it tried to change a file that fixes are not allowed to touch.",
  fit: "its change did not fit your code.",
  secret: "its change would have shown a key or password.",
  rules: "its change broke one of our safety rules (for example too big, risky SQL, an old migration or a new website).",
  library: "it needed a library your project does not have.",
  note: "its explanation contained a web address or a key.",
  checks: "after its change the problem was still there, a new one appeared, or the code no longer parsed.",
} as const;

// Used in place of a reason that would send the founder somewhere or show a key.
const NO_SAFE_REASON = "it found no safe way to do this.";

// The guard adds "Add NAME to your environment variables" for every new variable. If the AI's own steps already name it, once is enough.
function mergeSetupSteps(written: readonly string[], required: readonly string[]): string[] {
  const named = new Set(written.flatMap((step) => step.match(/[A-Z][A-Z0-9_]{2,}/g) ?? []));
  const missing = required.filter((step) => !named.has(/^Add ([A-Z][A-Z0-9_]*) /.exec(step)?.[1] ?? ""));
  return [...new Set([...written, ...missing])];
}

type Checked = { ok: true; accepted: AcceptedFix } | { ok: false; why: keyof typeof WHY; problems: string[] };

export function makeFixTools(input: { repo: FixRepo; resolves: readonly string[] }) {
  const { repo } = input;
  const state: FixToolState = { accepted: null, proposals: 0, refused: 0, lastReason: null, gaveUp: null, finished: false, filesRead: 0, infraErrors: 0 };
  // The real text of every file the agent read. Only these can be changed.
  const originals = new Map<string, string>();
  const asked = new Set<string>(); // distinct files asked for, so parallel calls can not pass the limit
  const migrationPaths = repo.rules.files.filter((file) => file.kind === "migration").map((file) => file.path);

  const backend = async <T>(work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> => {
    try {
      return { ok: true, value: await work() };
    } catch (error) {
      state.infraErrors += 1;
      console.warn(`[fix-agent] tool backend failed: ${error instanceof Error ? error.name : "unknown"}`);
      return { ok: false };
    }
  };

  // Every library the project lists or already imports. A patch may use these and nothing else.
  let libraries: Promise<{ known: Set<string>; aliases: string[] }> | null = null;
  const knownLibraries = () =>
    (libraries ??= (async () => {
      const known = new Set(knownPackagesOf(repo.rules.files.flatMap((file) => file.imports)));
      const manifests = [...repo.paths].filter((path) => path.split("/").at(-1) === "package.json").slice(0, MAX_MANIFESTS);
      for (const path of manifests.length > 0 ? manifests : ["package.json"]) {
        const read = await backend(() => repo.readFile(path));
        if (read.ok && read.value !== null) for (const name of dependenciesOf(read.value)) known.add(name);
      }
      const aliases: string[] = [];
      for (const path of [...repo.paths].filter((item) => /(?:^|\/)(?:ts|js)config[\w.]*\.json$/.test(item)).slice(0, MAX_MANIFESTS)) {
        const read = await backend(() => repo.readFile(path));
        if (read.ok && read.value !== null) aliases.push(...aliasesOf(read.value));
      }
      return { known, aliases };
    })());

  async function check(edits: FixEdit[], note: FixNote, risk: FixRisk): Promise<Checked> {
    const no = (why: keyof typeof WHY, ...problems: string[]): Checked => ({ ok: false, why, problems });
    const badPaths = edits.map((edit) => refusePath(edit.path) ?? (looksLikeEnvFile(edit.path) ? "Fixes never touch env files." : null)).filter((reason) => reason !== null);
    if (badPaths.length > 0) return no("path", ...badPaths);
    for (const edit of edits) {
      if (edit.kind === "replace" && !originals.has(edit.path)) return no("fit", `Read "${edit.path}" with read_file before you change it.`);
      if (edit.find?.includes(MASK) || edit.replace.includes(MASK)) return no("secret", `The edit to "${edit.path}" contains a masked secret. Change only lines without ${MASK}...].`);
      if (edit.kind === "create") {
        // The code map skips some files, so the repo itself is asked too.
        const there = repo.paths.has(edit.path) ? ({ ok: true, value: "" } as const) : await backend(() => repo.readFile(edit.path));
        if (!there.ok) return no("fit", TOOL_DOWN);
        if (there.value !== null) return no("fit", `"${edit.path}" already exists. Use a "replace" edit.`);
      }
    }

    const applied = applyEdits(originals, edits);
    if (isApplyError(applied)) return no("fit", applied.error);
    // The diff shows lines around the change, which the model only ever saw masked.
    if (diffShowsSecret(applied.diff, originals)) return no("secret", "The diff would show a secret that is written in this file. If you can't change it without that, call give_up.");
    if (applied.diff.length > MAX_DIFF_CHARS) return no("rules", "The change is far too big. Make it smaller.");

    const guard = guardEdits(edits, { files: originals, migrationPaths, knownEnvVars: new Set(repo.envVars), changedLines: applied.stats.linesAdded + applied.stats.linesRemoved });
    const sql = sqlRules(edits);
    if (guard.refusals.length > 0 || sql.refusals.length > 0) return no("rules", ...guard.refusals, ...sql.refusals);
    const { known, aliases } = await knownLibraries();
    const unlisted = unlistedImports(originals, applied.files, known, aliases);
    if (unlisted.length > 0) return no("library", `Your change imports ${unlisted.join(", ")}, which the project does not have. Never add a dependency.`);
    const wording = noteProblems(note);
    if (wording.length > 0) return no("note", ...wording);

    const result = runFixChecks({ edits, original: originals, ruleInputs: repo.rules, resolves: input.resolves });
    if (!result.applies || !result.parses || result.ruleRerun === "still_there" || result.introduced) return no("checks", ...result.problems);

    return {
      ok: true,
      accepted: {
        edits,
        diff: applied.diff,
        stats: applied.stats,
        note: { ...note, setupSteps: mergeSetupSteps(note.setupSteps, guard.setupSteps) },
        risk,
        checks: { applies: result.applies, parses: result.parses, ruleRerun: result.ruleRerun, flags: [...guard.flags, ...sql.flags, ...codeFlags(edits)] },
      },
    };
  }

  const tools = {
    read_file: tool({
      description: `Read one whole file at the audited commit. Every line starts with its number and a bar ("  12| "); leave that prefix out of "find". At most ${MAX_FILES_TO_READ} different files.`,
      inputSchema: strictInput(ReadInput),
      strict: true,
      execute: async ({ path }) => {
        if (!repo.paths.has(path) || looksLikeEnvFile(path)) return "That file can't be read. Use search_code to find the exact path (env files are never readable).";
        if (!asked.has(path)) {
          if (asked.size >= MAX_FILES_TO_READ) return `You have read ${MAX_FILES_TO_READ} files, which is the most allowed. Propose your fix or call give_up.`;
          asked.add(path);
        }
        let text = originals.get(path);
        if (text === undefined) {
          const read = await backend(() => repo.readFile(path));
          if (!read.ok) {
            asked.delete(path); // not the model's fault: it does not use up a file
            return TOOL_DOWN;
          }
          if (read.value === null) return "That file does not exist at the audited commit.";
          text = read.value;
        }
        const masked = maskSecrets(text);
        if (masked.length > MAX_READ_CHARS) return "That file is too large to read here. If the fix needs it, call give_up.";
        originals.set(path, text);
        state.filesRead = originals.size;
        const numbered = masked.split("\n").map((content, index) => `${String(index + 1).padStart(4, " ")}| ${content.replace(/\r$/, "")}`);
        return wrapUntrusted({ path }, numbered.join("\n"));
      },
    }),

    search_code: tool({
      description: `Search the repository by words or by meaning. Returns up to ${MAX_HITS} matches with a short snippet.`,
      inputSchema: strictInput(SearchInput),
      strict: true,
      execute: async ({ query }) => {
        const searched = await backend(() => repo.searchCode(query));
        if (!searched.ok) return TOOL_DOWN;
        if (searched.value.length === 0) return "No matches. Try other words.";
        return searched.value
          .slice(0, MAX_HITS)
          .map((hit) => wrapUntrusted({ path: hit.path, lines: `${hit.startLine}-${hit.endLine}` }, maskSecrets(`symbol: ${hit.symbol ?? "-"}\n${hit.snippet.split("\n").slice(0, MAX_SNIPPET_LINES).join("\n")}`)))
          .join("\n");
      },
    }),

    list_env_vars: tool({
      description: "The names of the environment variables the code already uses. Names only, never values.",
      inputSchema: strictInput(EmptyInput),
      strict: true,
      execute: async () => {
        const names = [...new Set(repo.envVars)].sort().slice(0, MAX_ENV_NAMES);
        return names.length === 0 ? "The code uses no environment variables." : wrapUntrusted({ path: "." }, names.join("\n"));
      },
    }),

    propose_fix: tool({
      description: `Check a fix. It applies the edits in memory and runs our safety checks. You get { ok: true } or { ok: false, problems }. You have ${MAX_PROPOSALS} proposals. Nothing is saved yet.`,
      inputSchema: strictInput(ProposeInput),
      strict: true,
      execute: async ({ edits, note, risk }) => {
        if (state.proposals >= MAX_PROPOSALS) return { ok: false as const, problems: [`You have used your ${MAX_PROPOSALS} proposals. Call finish or give_up.`] };
        state.proposals += 1; // counted before any await, so parallel calls can not pass the limit
        const checked = await check(
          edits.map((edit) => ({ path: edit.path, kind: edit.kind, replace: edit.replace, ...(edit.kind === "replace" && edit.find !== undefined ? { find: edit.find } : {}) })),
          cleanNote(note),
          risk,
        );
        if (!checked.ok) {
          state.refused += 1;
          state.lastReason = WHY[checked.why];
          return { ok: false as const, problems: checked.problems };
        }
        state.accepted = checked.accepted;
        return { ok: true as const, next: "Call finish." };
      },
    }),

    give_up: tool({
      description: "Call this when you can't fix the finding safely. It ends your run.",
      inputSchema: strictInput(GiveUpInput),
      strict: true,
      execute: async ({ reason }) => {
        const said = plainSentence(reason);
        state.gaveUp = hasLink(said) || hasSecret(said) ? NO_SAFE_REASON : said;
        return { ok: true as const };
      },
    }),

    finish: tool({
      description: "Call this after propose_fix answered ok. It ends your run.",
      inputSchema: strictInput(EmptyInput),
      strict: true,
      execute: async () => {
        if (!state.accepted) return { ok: false as const, error: "No fix has passed yet. Call propose_fix, or give_up." };
        state.finished = true;
        return { ok: true as const };
      },
    }),
  } satisfies ToolSet;

  return { tools, state };
}
