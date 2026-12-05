// proveFindings, with every outside thing passed in (Day 17), so the Node test runner can run it with fakes. prove.ts wires the real ones.
//
// Two parts that do not depend on each other:
//  - the DATABASE part: find the target, read the catalog, check each database finding, and look for open tables no finding names;
//  - the WEBSITE part: on a verified site (or the sandbox), scan the JavaScript once and check the "secret key in the browser" findings.
// It never writes to the founder's project or site and never reads a row.
import { countAsStranger } from "./anon-count.ts";
import type { BundleScan } from "./bundle-scan.ts";
import { readCatalog } from "./catalog.ts";
import { CHECKS, SITE_RULES, bareName, type CheckTarget, type ProofDraft, type SiteScan } from "./checks.ts";
import { MAX_TABLES, createBudget, type Budget } from "./limits.ts";
import { LiveAuthError, type Catalog, type LiveMode, type LiveTarget, type ReadyTarget, type StrangerCount } from "./types.ts";

export type StoredFinding = { id: string; ruleId: string; symbol: string | null; status: string; detector: string };
export type SiteToScan = { url: string; allowLocalOrigin?: string | undefined };
export type NoSite = { reason: string };

export type ProveDeps = {
  resolveTarget(budget: Budget): Promise<LiveTarget>;
  listFindings(): Promise<StoredFinding[]>; // every finding of the app, any status
  saveProof(findingId: string, draft: ProofDraft): Promise<void>;
  setLiveStatus(status: LiveStatus, message: string | null, ms: number): Promise<void>; // does nothing without a scan
  isScanRunning(): Promise<boolean>; // false without a scan
  saveLiveFinding(table: string): Promise<string>; // only called while the scan is running; returns the finding id
  resolveSite(): Promise<SiteToScan | NoSite | null>; // null = no site, or not verified
  scanSite(site: SiteToScan, timeLeftMs?: number): Promise<BundleScan>; // throws when the site cannot be loaded
  send?: typeof fetch; // the Data API
  budget?: Budget;
  now(): number;
};

export type LiveStatus = "skipped" | "ran" | "failed";

export type ProofRow = { ruleId: string; symbol: string; checkId: string; result: ProofDraft["result"]; summary: string };

export type ProveResult = {
  mode: LiveMode | "none"; // the database target
  checked: number;
  proven: number;
  notReproduced: number;
  inconclusive: number;
  liveOnly: number;
  ms: number;
  rows: ProofRow[]; // what was decided, for the script and the logs of a developer
  message?: string; // plain English, when something stopped part of the run
};

const RECONNECT = "Reconnect Supabase to run live checks";
const UNREADABLE = "We couldn't read your live database. Try again in a few minutes.";
const VERIFY_SITE = "Verify your site to run this check";
const SITE_DOWN = "We couldn't load your site.";
const NOT_SAVED = "Some results couldn't be saved.";
const WRITE_GRACE_MS = 2_000; // a write that had already started when the time ran out
export const OUT_OF_TIME = "Live checks ran out of time, so some findings weren't checked.";
const NO_CATALOG: Catalog = { tables: null, policies: null, functions: null, unindexedFks: null };
const describe = (error: unknown) => (error instanceof Error ? error.name : "unknown");

type PartState = "ran" | "failed" | "reconnect" | "none";
type Proving = { id: string; ruleId: string; symbol: string | null; detector: string; status?: string };

// timeMs: the most the whole run may take. When it is up, what is saved stays, nothing more is written, and the caller gets its answer.
export async function proveFindingsCore(deps: ProveDeps, options: { findingIds?: string[]; timeMs?: number } = {}): Promise<ProveResult> {
  const started = deps.now();
  const budget = deps.budget ?? createBudget();
  const rows: ProofRow[] = [];
  const messages: string[] = [];
  let liveOnly = 0;
  let mode: ProveResult["mode"] = "none";
  const deadline = options.timeMs === undefined ? null : started + options.timeMs;
  let closed = false; // the time limit ended the run: nothing may be written any more
  let cut = false; // something was left unchecked because of the time
  let unsaved = 0; // checks whose result could not be saved
  let writing: Promise<unknown> = Promise.resolve(); // the write that is under way
  const timeLeft = () => (deadline === null ? undefined : Math.max(0, deadline - deps.now()));
  const outOfTime = (): boolean => {
    if (!closed && (deadline === null || deps.now() < deadline)) return false;
    cut = true;
    return true;
  };

  // One check, one proof. Whatever goes wrong with one stays with that one.
  async function prove(finding: Proving, catalog: Catalog, target: CheckTarget): Promise<void> {
    const check = CHECKS[finding.ruleId];
    if (!check || outOfTime()) return;
    let draft: ProofDraft | null;
    try {
      draft = await check(finding, catalog, target);
    } catch (error) {
      console.warn(`[live] check ${finding.ruleId} failed: ${describe(error)}`);
      draft = { checkId: "check_error", kind: "sql_probe", result: "inconclusive", summary: "We couldn't check this just now.", data: {} };
    }
    if (!draft || outOfTime()) return; // the check itself may have taken the rest of the time
    try {
      const write = deps.saveProof(finding.id, draft);
      writing = write.catch(() => {});
      await write;
    } catch (error) {
      unsaved += 1;
      console.warn(`[live] could not save a proof: ${describe(error)}`);
      return;
    }
    rows.push({ ruleId: finding.ruleId, symbol: finding.symbol ?? "", checkId: draft.checkId, result: draft.result, summary: draft.summary });
  }

  async function databasePart(all: StoredFinding[], wanted: StoredFinding[]): Promise<PartState> {
    let ready: ReadyTarget | null = null;
    try {
      const target = await deps.resolveTarget(budget);
      if (target.mode === "none") {
        messages.push(target.reason);
        return "none";
      }
      ready = target;
      mode = target.mode;
      const catalog = await readCatalog(ready, budget);
      if (!catalog.tables && !catalog.policies && !catalog.functions && !catalog.unindexedFks) {
        messages.push(UNREADABLE);
        return "failed";
      }

      // At most MAX_TABLES tables per run: the ones findings are about first, then the rest by name.
      const named = new Set(wanted.flatMap((f) => (f.symbol ? [bareName(f.symbol).split(".")[0] as string] : [])));
      const ordered = [...(catalog.tables ?? [])].sort((a, b) => Number(named.has(b.name)) - Number(named.has(a.name)) || a.name.localeCompare(b.name));
      const inspected = new Set(ordered.slice(0, MAX_TABLES).map((t) => t.name));

      const counts = new Map<string, StrangerCount | null>();
      const checkTarget: CheckTarget = {
        isInspected: (table) => inspected.has(table),
        async countAsStranger(table) {
          if (counts.has(table)) return counts.get(table) as StrangerCount | null;
          let seen: StrangerCount | null = null;
          try {
            seen = await countAsStranger(ready as ReadyTarget, table, { signal: budget.take(), ...(deps.send ? { send: deps.send } : {}) });
          } catch (error) {
            console.warn(`[live] count failed: ${describe(error)}`);
          }
          counts.set(table, seen);
          return seen;
        },
      };

      for (const finding of wanted) await prove(finding, catalog, checkTarget);

      // Tables that are open in the live database and that no code finding names (typically made by hand in the dashboard).
      if (!options.findingIds) {
        const rlsFindings = all.filter((f) => f.ruleId === "rls.disabled" && f.symbol);
        // A "fixed" code finding no longer names its table: if the live database was never migrated, the table must show up here.
        const namedByCode = new Set(rlsFindings.filter((f) => f.detector !== "live" && f.status !== "fixed").map((f) => bareName(f.symbol as string)));
        const knownLive = new Map(rlsFindings.filter((f) => f.detector === "live").map((f) => [bareName(f.symbol as string), f]));
        const open = ordered.slice(0, MAX_TABLES).filter((t) => !t.rlsEnabled && !namedByCode.has(t.name));
        const running = open.length > 0 && (await deps.isScanRunning());
        liveOnly = open.length; // found only in the live database, saved or not
        for (const table of open) {
          const known = knownLive.get(table.name);
          // A dismissed live finding stays as the founder left it. Without a running scan nothing can be saved: it is only counted.
          if (!running || known?.status === "dismissed" || outOfTime()) continue;
          try {
            const id = await deps.saveLiveFinding(table.name); // saving a known one again marks it as seen in this scan
            // A known open one was already checked above with the other findings.
            if (!known || (known.status !== "open" && known.status !== "proven")) await prove({ id, ruleId: "rls.disabled", symbol: table.name, detector: "live" }, catalog, checkTarget);
          } catch (error) {
            console.warn(`[live] could not save a live finding: ${describe(error)}`);
          }
        }
      }

      const skippedTables = Math.max(0, ordered.length - MAX_TABLES);
      if (skippedTables > 0) messages.push(`Your database has ${ordered.length} tables; one run checks ${MAX_TABLES}, so ${skippedTables} were not looked at.`);
      return "ran";
    } catch (error) {
      if (error instanceof LiveAuthError) {
        messages.push(RECONNECT);
        return "reconnect";
      }
      console.warn(`[live] database part failed: ${describe(error)}`);
      messages.push(UNREADABLE);
      return "failed";
    } finally {
      await ready?.close?.().catch(() => console.warn("[live] could not close the database connection"));
    }
  }

  async function websitePart(wanted: StoredFinding[]): Promise<PartState> {
    if (wanted.length === 0) return "none";
    try {
      const site = await deps.resolveSite();
      if (!site || "reason" in site) {
        messages.push(site ? site.reason : VERIFY_SITE);
        return "none";
      }
      // One scan per run, shared by every website finding.
      let scanned: Promise<SiteScan> | null = null;
      let reached = true;
      const target: CheckTarget = {
        isInspected: () => false,
        countAsStranger: async () => null,
        scanSite: () =>
          (scanned ??= deps.scanSite(site, timeLeft()).then(
            (scan): SiteScan => ({ state: "scanned", scan }),
            (error: unknown): SiteScan => {
              reached = false;
              console.warn(`[live] site scan failed: ${describe(error)}`);
              return { state: "unreachable", reason: (error as { reason?: string }).reason };
            },
          )),
      };
      for (const finding of wanted) await prove(finding, NO_CATALOG, target);
      if (!reached) messages.push(SITE_DOWN);
      return reached ? "ran" : "failed";
    } catch (error) {
      console.warn(`[live] website part failed: ${describe(error)}`);
      return "failed";
    }
  }

  let database: PartState = "failed";
  let website: PartState = "none";
  async function run(): Promise<void> {
    try {
      const all = await deps.listFindings();
      const wanted = all.filter(
        (f) => (f.status === "open" || f.status === "proven") && Object.hasOwn(CHECKS, f.ruleId) && (!options.findingIds || options.findingIds.includes(f.id)),
      );
      const forDatabase = wanted.filter((f) => !SITE_RULES.has(f.ruleId));
      // A re-check of a website finding has no business in the database.
      database = options.findingIds && forDatabase.length === 0 ? "none" : await databasePart(all, forDatabase);
      website = await websitePart(wanted.filter((f) => SITE_RULES.has(f.ruleId)));
    } catch (error) {
      console.warn(`[live] run failed: ${describe(error)}`);
      messages.push(UNREADABLE);
    }
  }

  // The backstop: if something does not come back in time (a hanging request), stop waiting for it.
  if (deadline === null) await run();
  else {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(
        () => {
          closed = true;
          cut = true;
          resolve();
        },
        Math.max(0, deadline - deps.now()),
      );
    });
    await Promise.race([run(), limit]);
    clearTimeout(timer);
    if (closed) {
      // Let a write that had already started land, so the status says what is really saved.
      let grace: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([writing, new Promise<void>((resolve) => (grace = setTimeout(resolve, WRITE_GRACE_MS)))]);
      clearTimeout(grace);
    }
  }

  // "failed" when the founder has to act (reconnect) or nothing that was tried worked; "skipped" when nothing could be tried.
  // Cut off by the clock: "ran" if anything was checked, otherwise "failed".
  const parts = [database, website] as PartState[];
  const status: LiveStatus = parts.includes("reconnect") || (unsaved > 0 && rows.length === 0)
    ? "failed"
    : cut
      ? rows.length > 0
        ? "ran"
        : "failed"
      : parts.includes("ran")
        ? "ran"
        : parts.includes("failed")
          ? "failed"
          : "skipped";
  if (unsaved > 0) messages.push(NOT_SAVED);
  if (cut) messages.push(OUT_OF_TIME);
  const message = [...messages].join(" ");
  const checked = [...rows]; // a late check must not change the numbers we report
  const ms = deps.now() - started;
  closed = true;
  await deps.setLiveStatus(status, message || null, ms);

  return {
    mode,
    checked: checked.length,
    proven: checked.filter((r) => r.result === "proven").length,
    notReproduced: checked.filter((r) => r.result === "not_reproduced").length,
    inconclusive: checked.filter((r) => r.result === "inconclusive").length,
    liveOnly,
    ms,
    rows: checked,
    ...(message ? { message } : {}),
  };
}
