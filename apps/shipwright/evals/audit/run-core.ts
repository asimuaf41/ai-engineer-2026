// The decisions of the eval runner (run.ts), with no database and no network, so they are unit-tested.
import { parseArgs } from "node:util";
import { AUDIT_MODEL_BY_AREA, AUDIT_MODELS, type AuditModelKey } from "../../src/lib/ai/audit-models-core.ts";
import { AREAS, type Area } from "../../src/lib/audit/catalog.ts";
import { clean } from "../../src/lib/audit/eval-core.ts";
import { MAX_DETAILS, type SourceScore } from "./score.ts";

export const MAX_BUDGET_USD = 20;

export class UsageError extends Error {}

export type Options = {
  mode: "full" | "rules";
  models: Record<Area, AuditModelKey>;
  repeats: number;
  budgetUsd: number;
  label: string;
  repos: string[];
  baseline: boolean;
  allowRemote: boolean;
};

const isModel = (value: string): value is AuditModelKey => Object.hasOwn(AUDIT_MODELS, value);
const isArea = (value: string): value is Area => (AREAS as readonly string[]).includes(value);

export function parseOptions(argv: readonly string[], knownRepos: readonly string[]): Options {
  let values: { mode: string; models?: string; repeats: string; budget: string; label?: string; repos?: string; baseline: boolean; "allow-remote": boolean };
  try {
    values = parseArgs({
      args: argv.filter((arg) => arg !== "--"),
      options: {
        mode: { type: "string", default: "full" },
        models: { type: "string" },
        repeats: { type: "string", default: "1" },
        budget: { type: "string", default: "5" },
        label: { type: "string" },
        repos: { type: "string" },
        baseline: { type: "boolean", default: false },
        "allow-remote": { type: "boolean", default: false },
      },
    }).values;
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : "Unknown option.");
  }

  const { mode } = values;
  if (mode !== "full" && mode !== "rules") throw new UsageError("--mode is full or rules.");

  const models: Record<Area, AuditModelKey> = { ...AUDIT_MODEL_BY_AREA }; // what the app runs, unless --models says otherwise
  for (const pair of values.models?.split(",") ?? []) {
    const [area = "", model = ""] = pair.split("=").map((part) => part.trim());
    if (!isArea(area) || !isModel(model)) throw new UsageError(`--models takes area=model. Areas: ${AREAS.join(", ")}. Models: ${Object.keys(AUDIT_MODELS).join(", ")}.`);
    models[area] = model;
  }

  const repeats = Number(values.repeats);
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 3) throw new UsageError("--repeats is 1, 2 or 3.");
  const budgetUsd = Number(values.budget);
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0 || budgetUsd > MAX_BUDGET_USD) throw new UsageError(`--budget is more than 0 and at most ${MAX_BUDGET_USD} (USD).`);

  const repos = values.repos ? [...new Set(values.repos.split(",").map((repo) => repo.trim()))] : [...knownRepos];
  const unknown = repos.filter((repo) => !knownRepos.includes(repo));
  if (unknown.length > 0) throw new UsageError(`Unknown repo "${unknown.join(", ")}". The golden set has: ${knownRepos.join(", ")}.`);
  if (values.baseline && repos.length !== knownRepos.length) throw new UsageError("--baseline needs all repos: a baseline of some of them can't be compared.");

  const label = (values.label ?? `${mode} run`).trim();
  if (label.length < 1 || label.length > 100) throw new UsageError("--label is 1 to 100 characters.");

  return { mode, models, repeats, budgetUsd, label, repos, baseline: values.baseline, allowRemote: values["allow-remote"] };
}

// Why the eval must not start. null = go on.
export function refusal(input: { nodeEnv: string | undefined; databaseUrl: string | undefined; allowRemote: boolean }): string | null {
  if (input.nodeEnv === "production") return "Refusing to run: the eval uses the admin client and spends money, and NODE_ENV is production.";
  let host: string;
  try {
    host = new URL(input.databaseUrl ?? "").hostname;
  } catch {
    return "Refusing to run: the Supabase URL is missing or not a URL.";
  }
  if (["127.0.0.1", "localhost", "[::1]"].includes(host) || input.allowRemote) return null;
  return `Refusing to run: ${host} is not a local database. The eval writes scans and results with the admin key. If that is what you want, add --allow-remote.`;
}

// One agent's row of the audit (agent_runs).
export type AgentCost = { agent: string; status: string; costUsd: number; dropped: number; durationMs: number };

export type CaseRow = SourceScore & { repo: string; attempt: number; dropped: number; cost_usd: number; duration_ms: number };

// The rows saved for one audit (one repo, one attempt): one per source. The Supabase settings agent has no source of its own, so
// its money and dropped drafts go to "security" (as its false alarms do, see score.ts); otherwise the budget would not see them.
export function caseRows(input: {
  repo: string;
  attempt: number;
  scores: readonly SourceScore[];
  agents: readonly AgentCost[];
  notes: readonly string[];
  rulesOnly: boolean;
  rulesMs: number;
}): CaseRow[] {
  const sourceOfAgent = (agent: string) => (agent === "supabase_config" ? "security" : agent);
  const scores = input.rulesOnly ? input.scores.filter((score) => score.source === "rules") : input.scores;
  return scores.map((score) => {
    const mine = input.agents.filter((agent) => sourceOfAgent(agent.agent) === score.source);
    // A failed audit or agent is written on the row it concerns; a failed AUDIT on the first row ("rules").
    const notes = [
      ...(score.source === "rules" ? input.notes : []),
      ...mine.filter((agent) => agent.status !== "succeeded").map((agent) => `${agent.agent} ${agent.status}`),
    ].map((note) => clean(note).slice(0, 150));
    return {
      ...score,
      details: [...notes, ...score.details].slice(0, MAX_DETAILS),
      repo: input.repo,
      attempt: input.attempt,
      dropped: mine.reduce((sum, agent) => sum + agent.dropped, 0),
      cost_usd: Math.round(mine.reduce((sum, agent) => sum + agent.costUsd, 0) * 10_000) / 10_000,
      duration_ms: score.source === "rules" ? input.rulesMs : Math.max(0, ...mine.map((agent) => agent.durationMs)),
    };
  });
}

// What server.eval_summary and server.eval_gate return (only the fields printed here).
export type Summary = {
  audits: number;
  tp: number;
  fp: number;
  fn: number;
  recall: number | null;
  precision: number | null;
  falseAlarmsPerAudit: number | null;
  decoysFlagged: number;
  costUsd: number;
  costPerAudit: number | null;
  flaky: number;
  bySource: { source: string; tp: number; fp: number; fn: number; decoys: number; costUsd: number; recall: number | null; precision: number | null }[];
  byRepo: { repo: string; tp: number; fp: number; fn: number; decoys: number }[];
};
export type Gate = { pass: boolean; reasons: string[]; baselineId: string | null };

const show = (value: number | null) => (value === null ? "-" : String(value));

function table(head: string[], rows: (string | number)[][]): string {
  const widths = head.map((title, i) => Math.max(title.length, ...rows.map((row) => String(row[i]).length)));
  const line = (cells: (string | number)[]) => cells.map((cell, i) => String(cell).padEnd(widths[i]!)).join("  ").trimEnd();
  return [line(head), line(widths.map((width) => "-".repeat(width))), ...rows.map(line)].join("\n");
}

export function formatRun(summary: Summary, gate: Gate): string {
  return [
    table(
      ["source", "tp", "fp", "fn", "decoys", "recall", "precision", "cost USD"],
      summary.bySource.map((s) => [s.source, s.tp, s.fp, s.fn, s.decoys, show(s.recall), show(s.precision), s.costUsd]),
    ),
    table(["repo", "tp", "fp", "fn", "decoys"], summary.byRepo.map((r) => [r.repo, r.tp, r.fp, r.fn, r.decoys])),
    table(
      ["recall", "precision", "false alarms/audit", "decoys", "cost/audit", "flaky", "audits", "cost USD"],
      [[show(summary.recall), show(summary.precision), show(summary.falseAlarmsPerAudit), summary.decoysFlagged, show(summary.costPerAudit), summary.flaky, summary.audits, summary.costUsd]],
    ),
    [`gate: ${gate.pass ? "PASSED" : "FAILED"}`, ...gate.reasons.map((reason) => `  ${reason}`)].join("\n"),
  ].join("\n\n");
}

const ratio = (part: number, whole: number) => (whole === 0 ? "-" : String(Math.round((part / whole) * 1000) / 1000));

// Per source with its model, from the saved rows: the database's summary has no cost per audit and no flaky count per source.
// "security" also holds the Supabase settings agent (see caseRows). Flaky = a repo whose hits differ between repeats.
export function areaTable(rows: readonly CaseRow[], models: Record<Area, AuditModelKey>): string {
  const lines = [...new Set(rows.map((row) => row.source))].map((source) => {
    const mine = rows.filter((row) => row.source === source);
    const sum = (pick: (row: CaseRow) => number) => mine.reduce((total, row) => total + pick(row), 0);
    const tp = sum((row) => row.tp);
    const audits = new Set(mine.map((row) => `${row.repo} ${row.attempt}`)).size;
    const flaky = [...new Set(mine.map((row) => row.repo))].filter((repo) => new Set(mine.filter((row) => row.repo === repo).map((row) => row.tp)).size > 1).length;
    return [
      // The security row carries the settings agent's money too, so name both models when they differ.
      source === "rules" ? "-" : [...new Set([models[source], ...(source === "security" ? [models.supabase_config] : [])])].map((key) => AUDIT_MODELS[key].id).join(" + "),
      source,
      ratio(tp, tp + sum((row) => row.fn)),
      ratio(tp, tp + sum((row) => row.fp)),
      sum((row) => row.decoys_flagged),
      (sum((row) => row.cost_usd) / audits).toFixed(4),
      flaky,
    ];
  });
  return table(["model", "area", "recall", "precision", "decoys", "cost/audit", "flaky"], lines);
}

export const exitCodeFor = (gate: Gate): 0 | 1 => (gate.pass ? 0 : 1);
