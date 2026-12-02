// The first user message of an audit agent: a map of the code and what the rules already found. Pure.
// The same input always gives the same text. Paths and names come from the founder's repo, so both lists sit inside
// <untrusted_code> tags, like everything else the agent reads from the repo.
import type { Finding } from "../schema.ts";
import type { CodeFileRow } from "../rules/types.ts";
import { symbolNames, wrapUntrusted } from "./tools.ts";

export const MAX_CODE_MAP_LINES = 400;
const KIND_ORDER = ["config", "lib", "migration", "page", "route", "server_action", "component", "test", "other"] as const;
const MAX_SYMBOLS = 6;
const MAX_ENV_VARS = 8;

function fileLine(file: CodeFileRow): string {
  const names = [...new Set(symbolNames(file.symbols))];
  const parts = [`- ${file.path}`];
  if (file.isClient) parts.push("client");
  if (names.length > 0) parts.push(`symbols: ${names.slice(0, MAX_SYMBOLS).join(", ")}${names.length > MAX_SYMBOLS ? ", ..." : ""}`);
  if (file.envVars.length > 0) parts.push(`env: ${file.envVars.slice(0, MAX_ENV_VARS).join(", ")}${file.envVars.length > MAX_ENV_VARS ? ", ..." : ""}`);
  return parts.join(" · ");
}

export function buildFirstMessage(files: CodeFileRow[], ruleFindings: Finding[]): string {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  const map: string[] = [];
  let used = 0;
  let hidden = 0;
  for (const kind of KIND_ORDER) {
    const group = sorted.filter((file) => file.kind === kind);
    if (group.length === 0) continue;
    map.push(`${kind} (${group.length})`);
    for (const file of group) {
      if (used < MAX_CODE_MAP_LINES) {
        map.push(fileLine(file));
        used += 1;
      } else hidden += 1;
    }
  }

  const leads = ruleFindings.map((finding) => `- ${finding.rule_id} · ${finding.file_path}${finding.symbol ? ` · ${finding.symbol}` : ""}`);

  return [
    `Code map of this repository (${files.length} files):`,
    "",
    wrapUntrusted({ path: "code map" }, map.join("\n")),
    hidden > 0 ? `... and ${hidden} more files are not listed here. Use list_files to see them.` : "",
    "",
    "Findings Shipwright's rules already made (do not report these again):",
    leads.length > 0 ? wrapUntrusted({ path: "rule findings" }, leads.join("\n")) : "(none)",
    "",
    "Start with your area.",
  ]
    .filter((line, index, all) => !(line === "" && all[index - 1] === ""))
    .join("\n");
}
