// The title, commit message and description of a fix pull request. Pure.
//
// Parts of this text come from the founder's repository and from the AI, and GitHub acts on what it reads: "@name" notifies a person,
// "fixes #12" closes an issue, and HTML, links and images are drawn. So every such part is made harmless and secrets are masked.
// On a PUBLIC repository anyone can read the pull request before it is merged, so it does not explain how the problem can be used.
import { maskSecrets } from "../agent/safety.ts";
import type { FixChecks, FixNote } from "../types.ts";

export type PrBodyFix = { baseSha: string; patchSha256: string; note: FixNote | null; checks: FixChecks | null };
export type PrBodyFinding = { title: string; ruleId: string; path: string | null; line: number | null };
export type PrBodyProof = { summary: string; at: string } | null;

export const PR_FOOTER = "Opened by Shipwright after an admin approved it. Shipwright never merges.";

const BREAK = "\u200b"; // invisible, and enough to stop GitHub from reading a mention, an issue number or a link
const MAX_FIELD = 1000;
const MAX_ITEMS = 10;
const MAX_TITLE = 150;
const MAX_SQL = 8000;

// Hidden and control characters go FIRST: a key with one invisible character inside would slip past the mask and be joined again.
const clean = (text: string): string => maskSecrets(text.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, ""));

const oneLine = (text: string, max: number): string => clean(text).replace(/[\s\u2028\u2029]+/g, " ").trim().slice(0, max);

// Stops GitHub from acting on the text: no mention, no issue reference, no link, and no "skip the checks" marker.
const defuse = (line: string): string =>
  line
    .replace(/@/g, `@${BREAK}`)
    .replace(/#(?=\d)/g, `#${BREAK}`)
    .replace(/\bGH-(?=\d)/gi, (found) => `${found.slice(0, 2)}${BREAK}-`)
    .replace(/:\/\//g, `:${BREAK}//`)
    .replace(/\bwww\./gi, (found) => `${found.slice(0, 3)}${BREAK}.`)
    .replace(/(skip ci|ci skip|no ci|skip actions|actions skip|no_ci)/gi, (found) => `${found.slice(0, 2)}${BREAK}${found.slice(2)}`)
    .replace(/skip-checks/gi, (found) => `${found.slice(0, 2)}${BREAK}${found.slice(2)}`);

// One line of plain text that GitHub will not act on. For titles and commit messages.
export const plain = (text: string, max = MAX_FIELD): string => defuse(oneLine(text, max));

// The same, for markdown: no HTML, no links or images, nothing that changes the layout of what follows.
function md(text: string): string {
  const escaped = oneLine(text, MAX_FIELD).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[\\`*_[\]!|~]/g, "\\$&");
  return defuse(escaped).replace(/^[#+=-]/, "\\$&");
}

const code = (text: string): string => `\`${clean(text).replace(/[`\r\n]+/g, " ").slice(0, 300)}\``;

function fenced(language: string, text: string): string {
  const safe = clean(text).slice(0, MAX_SQL);
  const longest = Math.max(0, ...[...safe.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${safe}\n${fence}`;
}

const list = (items: readonly string[], mark: string): string => items.slice(0, MAX_ITEMS).map((item) => `${mark} ${md(item)}`).join("\n");

// A title says what is wrong, so on a public repository it says nothing at all about the problem.
type Audience = { isPublic: boolean };
export const prTitle = (title: string, { isPublic }: Audience): string => `Shipwright: ${isPublic ? "suggested fix" : plain(title, MAX_TITLE)}`;
export const commitMessage = (title: string, { isPublic }: Audience): string => `fix: ${isPublic ? "suggested change" : plain(title, MAX_TITLE)} (Shipwright)`;

const RERUN = { gone: "problem gone", still_there: "problem still there", "n/a": "checked by a human only" } as const;
const IN_SHIPWRIGHT = "This repository is public, so the details are on the review page in Shipwright, not here.";

export function buildPrBody(fix: PrBodyFix, finding: PrBodyFinding, proof: PrBodyProof, { isPublic }: Audience): string {
  const { note, checks } = fix;
  const where = finding.path ? code(`${finding.path}${finding.line ? `:${finding.line}` : ""}`) : "not tied to one file";
  const details = [
    // On a public repository nothing that names the problem: no rule, no place, no proof.
    ...(isPublic ? [] : [`- Rule: ${code(finding.ruleId)}`, `- Where: ${where}`, proof ? `- Proof (${md(proof.at.slice(0, 10))}): ${md(proof.summary)}` : "- Proof: found by reading the code, not tested live"]),
    `- Checks: ${checks ? `applies ${checks.applies ? "yes" : "no"}, parses ${checks.parses ? "yes" : "no"}, ${RERUN[checks.ruleRerun]}` : "none saved"}`,
    `- Made from commit: ${code(fix.baseSha)}`,
    `- Approved diff (SHA-256): ${code(fix.patchSha256)}`,
  ];
  // Setup steps stay on public repositories too: merging without them can break the app.
  const before = [...(note?.setupSteps ?? []), "I read the changes in this pull request"];
  const undo = isPublic
    ? ["Revert this pull request. If it changed the database, a revert is not enough: the undo steps are on the review page in Shipwright."]
    : [md(note?.howToUndo ?? "Revert this pull request."), ...(note?.undoSql ? [fenced("sql", note.undoSql)] : [])];

  return [
    "## What was wrong",
    isPublic ? IN_SHIPWRIGHT : md(note?.whatWasWrong ?? finding.title),
    "## What this PR changes",
    isPublic ? "See the changed files." : md(note?.whatWeChanged ?? "See the changed files."),
    "## Before you merge",
    list(before, "- [ ]"),
    "## How to test",
    isPublic ? IN_SHIPWRIGHT : note?.howToTest.length ? list(note.howToTest, "-") : "Open the changed pages and check that they still work.",
    "## Risk",
    isPublic ? IN_SHIPWRIGHT : md(note?.risk ?? "Read the changes before you merge."),
    "## How to undo",
    ...undo,
    "<details>\n<summary>Technical details</summary>",
    details.join("\n"),
    "</details>",
    PR_FOOTER,
  ].join("\n\n");
}
