// One live check per rule (Day 17). Pure: a finding + the catalog (+ a way to count as a stranger) in, a small proof out.
// Proof data is names, yes/no, counts and status codes. Never a row value, never a key. Summaries are one sentence for a founder.
import type { BundleScan } from "./bundle-scan.ts";
import type { Catalog, StrangerCount } from "./types.ts";

export type LiveFinding = { ruleId: string; symbol: string | null; detector?: string; status?: string };

export type ProofDraft = {
  checkId: string;
  kind: "sql_probe" | "http_probe";
  result: "proven" | "not_reproduced" | "inconclusive";
  summary: string;
  data: Record<string, unknown>;
};

export type CheckTarget = {
  // HEAD count with the public key. null = the count could not be made (that never changes a catalog result).
  countAsStranger(table: string): Promise<StrangerCount | null>;
  // false = a table beyond the per-run table limit: not checked.
  isInspected(table: string): boolean;
  // What the website sends to visitors (scanned once per run). null = the site is not verified, so nothing may be scanned.
  scanSite?(): Promise<SiteScan | null>;
};

export type SiteScan = { state: "scanned"; scan: BundleScan } | { state: "unreachable"; reason?: string | undefined };

export type Check = (finding: LiveFinding, catalog: Catalog, target: CheckTarget) => Promise<ProofDraft | null>;

const MAX_NAMES = 10;

// "public.profiles" and "profiles" are the same thing; the catalog uses the bare name.
export const bareName = (symbol: string): string => symbol.trim().replace(/^public\./i, "").replace(/^"(.*)"$/, "$1");

const draft = (checkId: string, result: ProofDraft["result"], summary: string, data: Record<string, unknown> = {}): ProofDraft => ({
  checkId,
  kind: "sql_probe",
  result,
  summary: summary.slice(0, 300),
  data,
});

const unreadable = (checkId: string, what: string) => draft(checkId, "inconclusive", `We couldn't read your database's ${what}, so this isn't checked yet.`);

// What a stranger sees, for the sentence and the data. Only the status code and the number are kept.
async function strangerPart(target: CheckTarget, table: string): Promise<{ sentence: string | null; data: Record<string, unknown> }> {
  const seen = await target.countAsStranger(table);
  if (!seen) return { sentence: null, data: {} };
  const data = { httpStatus: seen.httpStatus, strangerCount: seen.count };
  if (seen.count !== null && seen.count > 0) return { sentence: `A stranger with your public key can count ${seen.count} ${seen.count === 1 ? "row" : "rows"} of ${table}.`, data };
  return { sentence: null, data };
}

// An AI finding's "symbol" is the label of the code chunk it quoted ("create table public.profiles", "POST"), not a database name.
// Anything that is not a plain name (optionally schema.name) can't be looked up: saying "not there" about it would be a false all-clear.
const NAME = /^[A-Za-z_][A-Za-z0-9_$]*$/;
const cantTell = (checkId: string) => draft(checkId, "inconclusive", "We can't tell which database object this finding is about, so a live check can't settle it.", {});

// Not found: a rule finding names a real object, so "not there" is an answer. For an AI finding it may just be our misreading.
const missing = (checkId: string, finding: LiveFinding, summary: string, data: Record<string, unknown>) =>
  finding.detector === "agent" ? cantTell(checkId) : draft(checkId, "not_reproduced", summary, data);

type TableGate = { stop: ProofDraft } | { table: string; rlsEnabled: boolean; anonHasAccess: boolean };
function tableGate(checkId: string, finding: LiveFinding, catalog: Catalog, target: CheckTarget): TableGate {
  const name = bareName(finding.symbol as string);
  // "storage.objects" and other schemas are not read: unknown, not "missing".
  if (!NAME.test(name)) return { stop: cantTell(checkId) };
  if (!catalog.tables) return { stop: unreadable(checkId, "tables") };
  const found = catalog.tables.find((table) => table.name === name);
  if (!found) return { stop: missing(checkId, finding, `There is no table called ${name} in your live database.`, { table: name, exists: false }) };
  if (!target.isInspected(name)) return { stop: draft(checkId, "inconclusive", `Your database has more tables than one run checks, and ${name} wasn't reached.`, { table: name }) };
  return { table: name, rlsEnabled: found.rlsEnabled, anonHasAccess: found.anonHasAccess };
}

// With RLS off, no access rule applies at all: "the rule is gone" would read as safe while the table is wide open.
const rlsIsOff = (checkId: string, table: string) => draft(checkId, "inconclusive", `Row level security is switched off on ${table}, so no access rule applies there at all.`, { table, rlsEnabled: false });

const rlsDisabled: Check = async (finding, catalog, target) => {
  if (!finding.symbol) return null;
  const gate = tableGate("rls_off", finding, catalog, target);
  if ("stop" in gate) return gate.stop;
  const { table, rlsEnabled, anonHasAccess } = gate;
  if (rlsEnabled) return draft("rls_off", "not_reproduced", `Row level security is switched on for ${table} in your live database.`, { table, rlsEnabled: true });
  const stranger = await strangerPart(target, table);
  const fallback = anonHasAccess
    ? `The ${table} table has no row level security, so your public key is not held back by any rule.`
    : `The ${table} table has no row level security. Your public key has no permission on it right now, but signed-in access or a new grant would not be held back by any rule.`;
  return draft("rls_off", "proven", stranger.sentence ?? fallback, { table, rlsEnabled: false, anonHasAccess, ...stranger.data });
};

// Who a policy lets in. Only permissive rules for the public key or signed-in people open anything up.
const opensTo = (policy: { permissive: boolean; roles: string[] }): "anyone" | "signed_in" | null => {
  if (!policy.permissive) return null;
  if (policy.roles.some((role) => role === "public" || role === "anon")) return "anyone";
  return policy.roles.includes("authenticated") ? "signed_in" : null;
};

const policyAlwaysTrue: Check = async (finding, catalog, target) => {
  if (!finding.symbol) return null;
  const gate = tableGate("policy_true", finding, catalog, target);
  if ("stop" in gate) return gate.stop;
  const { table, rlsEnabled } = gate;
  if (!rlsEnabled) return rlsIsOff("policy_true", table);
  if (!catalog.policies) return unreadable("policy_true", "access rules");
  const open = catalog.policies.filter((p) => p.table === table && opensTo(p) !== null && (p.qual?.trim() === "true" || p.withCheck?.trim() === "true"));
  if (open.length === 0) return draft("policy_true", "not_reproduced", `No access rule on ${table} lets everyone in any more.`, { table });
  const anyone = open.some((p) => opensTo(p) === "anyone");
  const stranger = anyone ? await strangerPart(target, table) : { sentence: null, data: {} };
  const fallback = anyone ? `An access rule on ${table} lets everyone in, because it is simply "true".` : `An access rule on ${table} lets every signed-in person in, because it is simply "true".`;
  return draft("policy_true", "proven", stranger.sentence ?? fallback, { table, policies: open.slice(0, MAX_NAMES).map((p) => ({ name: p.name, command: p.command, roles: p.roles.slice(0, 5) })), ...stranger.data });
};

const USER_EDITABLE = /\b(user_metadata|raw_user_meta_data)\b/i;

const userMetadata: Check = async (finding, catalog, target) => {
  if (!finding.symbol) return null;
  const gate = tableGate("user_metadata", finding, catalog, target);
  if ("stop" in gate) return gate.stop;
  const { table, rlsEnabled } = gate;
  if (!rlsEnabled) return rlsIsOff("user_metadata", table);
  if (!catalog.policies) return unreadable("user_metadata", "access rules");
  const trusting = catalog.policies.filter((p) => p.table === table && USER_EDITABLE.test(`${p.qual ?? ""} ${p.withCheck ?? ""}`));
  if (trusting.length === 0) return draft("user_metadata", "not_reproduced", `No access rule on ${table} trusts data the user can edit any more.`, { table });
  return draft("user_metadata", "proven", `An access rule on ${table} trusts user metadata, which any signed-in person can change about themselves.`, {
    table,
    policies: trusting.slice(0, MAX_NAMES).map((p) => ({ name: p.name, command: p.command })),
  });
};

// "make_me_admin", "public.make_me_admin" or "private.helper". Anything else is not a function name.
function functionName(symbol: string): { schema: string | null; name: string } | null {
  const parts = bareName(symbol).split(".");
  if (parts.length > 2 || !parts.every((part) => NAME.test(part))) return null;
  return parts.length === 2 ? { schema: parts[0] as string, name: parts[1] as string } : { schema: null, name: parts[0] as string };
}

const definerNoSearchPath: Check = async (finding, catalog) => {
  if (!finding.symbol) return null;
  const wanted = functionName(finding.symbol);
  if (!wanted) return cantTell("definer_path");
  const { name, schema } = wanted;
  if (!catalog.functions) return unreadable("definer_path", "functions");
  const matches = catalog.functions.filter((fn) => fn.name === name && (!schema || fn.schema === schema));
  if (matches.length === 0) {
    if (schema) return cantTell("definer_path"); // a schema we may not read
    return missing("definer_path", finding, `There is no function called ${name} in your live database.`, { function: name, exists: false });
  }
  const bad = matches.filter((fn) => fn.securityDefiner && !fn.hasSearchPath);
  if (bad.length === 0) return draft("definer_path", "not_reproduced", `The function ${name} no longer runs with extra rights without a fixed search path.`, { function: name });
  return draft("definer_path", "proven", `The function ${name} runs with extra rights and has no fixed search path in your live database.`, {
    function: name,
    schema: bad[0]?.schema,
    securityDefiner: true,
    hasSearchPath: false,
  });
};

const anonCanExecute: Check = async (finding, catalog) => {
  if (!finding.symbol) return null;
  const wanted = functionName(finding.symbol);
  // An AI finding about privilege escalation can be about a policy, not a function: "not reproduced" would be a false all-clear.
  const unsettled = draft("anon_execute", "inconclusive", "This finding isn't about a database function we can find, so a live check can't settle it.", {});
  if (!wanted) return unsettled;
  const { name, schema } = wanted;
  if (!catalog.functions) return unreadable("anon_execute", "functions");
  const matches = catalog.functions.filter((fn) => fn.name === name && (!schema || fn.schema === schema));
  if (matches.length === 0) return unsettled;
  const definers = matches.filter((fn) => fn.securityDefiner);
  if (definers.length === 0) return draft("anon_execute", "not_reproduced", `${name} no longer runs with extra rights.`, { function: name });
  // A trigger function runs only when the database fires it: nobody can call it, whatever the grants say.
  const callable = definers.filter((fn) => !fn.isTrigger);
  if (callable.length === 0) return draft("anon_execute", "not_reproduced", `${name} is a trigger function, so nobody can call it directly.`, { function: name, isTrigger: true });
  const exposed = callable.filter((fn) => fn.schema === "public");
  if (exposed.length === 0) return draft("anon_execute", "inconclusive", `${name} is not in the schema your API exposes, so we can't tell from here who can reach it.`, { function: name });
  if (exposed.some((fn) => fn.anonCanExecute)) {
    return draft("anon_execute", "proven", `Anyone with your public key is allowed to run ${name}, and it runs with extra rights.`, { function: name, schema: "public", securityDefiner: true, anonCanExecute: true });
  }
  if (exposed.some((fn) => fn.signedInCanExecute)) {
    return draft("anon_execute", "inconclusive", `Strangers can't run ${name}, but signed-in people can, and it runs with extra rights. Check what it lets them do.`, { function: name, anonCanExecute: false, signedInCanExecute: true });
  }
  return draft("anon_execute", "not_reproduced", `Neither strangers nor signed-in people can run ${name}.`, { function: name });
};

const missingFkIndex: Check = async (finding, catalog) => {
  if (!finding.symbol) return null;
  const [table, column, ...rest] = bareName(finding.symbol).split(".");
  if (!table || !column || rest.length > 0 || !NAME.test(table) || !NAME.test(column)) return cantTell("fk_index");
  if (!catalog.unindexedFks) return unreadable("fk_index", "indexes");
  return catalog.unindexedFks.some((fk) => fk.table === table && fk.column === column)
    ? draft("fk_index", "proven", `${table}.${column} points to another table and has no index in your live database.`, { table, column, indexed: false })
    : draft("fk_index", "not_reproduced", `${table}.${column} is not an unindexed foreign key in your live database.`, { table, column });
};

// The two "a secret key is in browser code" rules are proven by what the website really sends (never by the database).
// The scanner recognises SUPABASE service and secret keys only. A finding about another secret (OpenAI, Stripe, ...) must not be
// answered by it, in either direction.
const SUPABASE_SECRET_NAME = /SERVICE_ROLE|SERVICE_KEY|SUPABASE\w*(?:SECRET|SERVICE)|(?:SECRET|SERVICE)\w*SUPABASE/i;
const SITE_PROBLEM: Record<string, string> = {
  redirect: "Your address redirects somewhere else. Save the final address of your site, then check again.",
  refused: "That address isn't a public website, so we didn't load it.",
};

const bundleSecret: Check = async (finding, _catalog, target) => {
  const web = (result: ProofDraft["result"], summary: string, data: Record<string, unknown> = {}): ProofDraft => ({ ...draft("bundle_secret", result, summary, data), kind: "http_probe" });
  if (!target.scanSite) return null;
  if (!finding.symbol || !SUPABASE_SECRET_NAME.test(finding.symbol)) return web("inconclusive", "A website check can only recognise Supabase keys, so it can't settle this one.");
  const site = await target.scanSite();
  if (!site) return null;
  if (site.state === "unreachable") return web("inconclusive", SITE_PROBLEM[site.reason ?? ""] ?? "We couldn't load your site.");
  const { keys, files, complete } = site.scan;
  const first = keys[0];
  if (first) {
    const word = first.kind === "sb_secret" ? "secret key" : "service key";
    return web("proven", `Your site sends your ${word} to every visitor, in ${first.path}.`, {
      keys: keys.slice(0, 5).map((key) => ({ path: key.path.slice(0, 200), kind: key.kind, role: key.role, preview: key.preview })),
      keysFound: keys.length,
      filesScanned: files,
    });
  }
  // Nothing found in PART of a site is not the same as nothing found.
  if (!complete) return web("inconclusive", "We couldn't look at all of the files your site sends, so this isn't settled.", { filesScanned: files });
  const looked = `We found no secret key in the ${files} ${files === 1 ? "file" : "files"} your home page loads.`;
  // The scan starts at the home page: it can't prove a key is gone from every page, so it never takes back an earlier proof.
  if (finding.status === "proven") return web("inconclusive", `${looked} Your earlier proof stays, because other pages aren't covered.`, { filesScanned: files });
  return web("not_reproduced", `${looked} Files used only by other pages aren't covered.`, { filesScanned: files });
};

export const SITE_RULES: ReadonlySet<string> = new Set(["secrets.public_prefix", "secrets.service_key_client"]);

// Is there a live check that can say something about THIS finding? The database checks need a name to look up.
export const hasLiveCheck = (ruleId: string, symbol: string | null): boolean => Object.hasOwn(CHECKS, ruleId) && (SITE_RULES.has(ruleId) || Boolean(symbol));

export const CHECKS: Record<string, Check> = {
  "secrets.public_prefix": bundleSecret,
  "secrets.service_key_client": bundleSecret,
  "rls.disabled": rlsDisabled,
  "rls.policy_always_true": policyAlwaysTrue,
  "rls.user_metadata_in_policy": userMetadata,
  "rls.definer_no_search_path": definerNoSearchPath,
  "rls.privilege_escalation": anonCanExecute,
  "perf.missing_fk_index": missingFkIndex,
};
