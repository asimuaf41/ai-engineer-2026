// Opens the pull request for an APPROVED fix, and reads its state later. Pure: the database and GitHub are passed in, so the tests
// use fakes.
//
// This is the only code that writes to a founder's repository. It creates blobs, one tree, one commit, one NEW branch under
// shipwright/ and one pull request, and nothing else. `PrClient` lists every GitHub call it can make: there is no way to move or
// delete a branch, to merge, or to change a file on the default branch.
//
// Safe to run again after any failure: an existing pull request or branch is reused, but only when it holds exactly the diff the
// founder approved. People only ever see our own sentences, never GitHub's error text.
import { createHash } from "node:crypto";
import { describeForLog, explainGitHubError } from "../../github/errors.ts";
import { applyEdits, isApplyError } from "../apply.ts";
import type { FixChecks, FixEdit, FixNote, FixStatus } from "../types.ts";
import { safePrUrl } from "../view-model.ts";
import { branchName, BRANCH_PREFIX, gitBlobSha, holdsOnlyApproved, type ComparedFile } from "./branch.ts";
import { buildPrBody, commitMessage, prTitle, type PrBodyProof } from "./pr-body.ts";

type Repo = { owner: string; repo: string };
type Answer<T> = Promise<{ data: T }>;
export type PullData = {
  number: number;
  html_url: string;
  state: string;
  merged_at?: string | null;
  merged?: boolean;
  head: { ref: string; sha: string; repo: { full_name: string } | null };
  base: { ref: string };
};

export type PrClient = {
  repos: {
    get(args: Repo): Answer<{ full_name: string; private: boolean; default_branch: string }>;
    getContent(args: Repo & { path: string; ref: string }): Answer<unknown>;
    compareCommitsWithBasehead(args: Repo & { basehead: string }): Answer<{ ahead_by: number; files?: ComparedFile[] }>;
  };
  git: {
    getRef(args: Repo & { ref: string }): Answer<{ object: { sha: string } }>;
    getCommit(args: Repo & { commit_sha: string }): Answer<{ tree: { sha: string }; parents: { sha: string }[] }>;
    getTree(args: Repo & { tree_sha: string }): Answer<{ tree: { path?: string; mode?: string; sha?: string }[] }>;
    createBlob(args: Repo & { content: string; encoding: "utf-8" }): Answer<{ sha: string }>;
    createTree(args: Repo & { base_tree: string; tree: { path: string; mode: "100644" | "100755"; type: "blob"; sha: string }[] }): Answer<{ sha: string }>;
    createCommit(args: Repo & { message: string; tree: string; parents: string[] }): Answer<{ sha: string }>;
    createRef(args: Repo & { ref: string; sha: string }): Answer<unknown>;
  };
  pulls: {
    list(args: Repo & { head: string; state: "all"; per_page: number }): Answer<PullData[]>;
    get(args: Repo & { pull_number: number }): Answer<PullData>;
    create(args: Repo & { title: string; head: string; base: string; body: string }): Answer<PullData>;
  };
};

export type PrContext = {
  fix: {
    id: string;
    status: FixStatus;
    repoFullName: string | null; // the repo the fix was made from
    baseSha: string | null;
    edits: FixEdit[];
    patchSha256: string | null; // the hash of the diff the founder approved
    note: FixNote | null;
    checks: FixChecks | null;
    prNumber: number | null;
    prUrl: string | null;
  };
  finding: { title: string; ruleId: string; path: string | null; line: number | null; proof: PrBodyProof };
  app: { repoFullName: string; defaultBranch: string };
  installationId: number | null;
};

export type Installation = { permissions: { contents?: string; pull_requests?: string }; settingsUrl: string | null };

export type PrDeps = {
  load: () => Promise<PrContext | null>;
  installation: (installationId: number, signal: AbortSignal) => Promise<Installation>;
  claim: () => Promise<void>; // before writing: the fix can't be discarded for a minute
  client: (installationId: number, signal: AbortSignal) => Promise<PrClient>;
  markOpened: (input: { branch: string; prNumber: number; prUrl: string }) => Promise<void>;
  setState: (state: "opened" | "merged" | "closed") => Promise<void>;
  fail: (message: string, status: "failed" | "stale") => Promise<void>;
};

export type OpenPrResult =
  | { ok: true; url: string }
  | { ok: false; needs: "permissions"; url: string | null; message: string }
  | { ok: false; needs?: undefined; message: string };

export const OPEN_PR_TIMEOUT_MS = 30_000;

export const PR_MESSAGES = {
  notFound: "We couldn't find this fix.",
  notApproved: "Only an approved fix can become a pull request. Refresh the page.",
  reconnect: "Shipwright can't reach GitHub for this app. Reconnect GitHub, then try again.",
  permissions: "Shipwright is not allowed to open pull requests yet. Allow it on GitHub, then try again.",
  repoChanged: "Your app's repo changed. Make a new fix.",
  noRepo: "This fix was made before we saved which repo it belongs to. Make a new fix.",
  repoGone: "We can't see this repo anymore. Reconnect GitHub.",
  stale: "Your code changed since this fix was made. Make a new fix.",
  notRebuilt: "We couldn't rebuild exactly the change you approved. Make a new fix.",
  branchChanged: "The branch Shipwright uses for this fix was changed on GitHub. Make a new fix.",
  noDefaultBranch: "We can't find your default branch on GitHub. Reconnect GitHub, then try again.",
  database: "We couldn't read this fix from our database, so GitHub was not contacted. Try again in a moment.",
  notClaimed: "We couldn't start opening the pull request. Refresh the page, check this fix and try again.",
  branchRefused: "GitHub refused to create the branch. Check your branch rules for shipwright/ branches, then try again.",
  refused: "GitHub didn't accept the pull request. Check the branch on GitHub, then try again.",
  notSaved: "The pull request is open, but we couldn't save its link. Press Open pull request to finish.",
  slow: "GitHub took too long. Nothing is lost: press Open pull request to try again.",
  unreachable: "We couldn't reach GitHub just now. Press Open pull request to try again.",
} as const;

// The fix itself cannot become a pull request any more.
class Dead extends Error {
  status: "failed" | "stale";
  constructor(message: string, status: "failed" | "stale" = "failed") {
    super(message);
    this.status = status;
  }
}
// The fix stays approved; the person can try again.
class Later extends Error {}

const statusOf = (error: unknown): number | undefined =>
  typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : undefined;
const notAllowed = (error: unknown): boolean => statusOf(error) === 403 && error instanceof Error && /resource not accessible by integration/i.test(error.message);

// null when GitHub says 404.
async function orMissing<T>(work: Answer<T>): Promise<T | null> {
  try {
    return (await work).data;
  } catch (error) {
    if (statusOf(error) === 404) return null;
    throw error;
  }
}

const REPO_NAME = /^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/;
const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function repoOf(fullName: string): Repo {
  const parts = REPO_NAME.exec(fullName);
  if (!parts) throw new Dead(PR_MESSAGES.repoChanged);
  return { owner: parts[1] as string, repo: parts[2] as string };
}

type FileAt = { sha: string; content: string | null } | null; // null = no such path; content null = not a plain file

async function fileAt(client: PrClient, repo: Repo, path: string, ref: string): Promise<FileAt> {
  const data = await orMissing(client.repos.getContent({ ...repo, path, ref }));
  if (data === null) return null;
  const entry = data as { type?: unknown; sha?: unknown; content?: unknown; encoding?: unknown };
  const isFile = !Array.isArray(data) && entry.type === "file" && typeof entry.sha === "string" && typeof entry.content === "string" && entry.encoding !== "none";
  return isFile ? { sha: entry.sha as string, content: entry.content as string } : { sha: "", content: null };
}

type Approved = {
  base: Map<string, FileAt>; // each edited path at the commit the fix was made from
  after: Map<string, string>; // the new text of each changed file
  expected: Map<string, { sha: string; created: boolean }>;
};

// Rebuilds the change from the commit it was made from, and refuses unless it is byte for byte the diff the founder approved.
async function rebuildApproved(client: PrClient, repo: Repo, fix: PrContext["fix"] & { baseSha: string; patchSha256: string }): Promise<Approved> {
  const base = new Map<string, FileAt>();
  const originals = new Map<string, string>();
  for (const path of new Set(fix.edits.map((edit) => edit.path))) {
    const file = await fileAt(client, repo, path, fix.baseSha);
    base.set(path, file);
    if (file === null) continue;
    if (file.content === null) throw new Dead(PR_MESSAGES.notRebuilt);
    const bytes = Buffer.from(file.content, "base64");
    const text = bytes.toString("utf8");
    // A file that is not clean UTF-8 would be damaged when written back.
    if (!Buffer.from(text, "utf8").equals(bytes)) throw new Dead(PR_MESSAGES.notRebuilt);
    originals.set(path, text);
  }
  const applied = applyEdits(originals, fix.edits);
  if (isApplyError(applied) || createHash("sha256").update(applied.diff, "utf8").digest("hex") !== fix.patchSha256) {
    throw new Dead(PR_MESSAGES.notRebuilt);
  }
  const after = new Map([...applied.files].filter(([path, text]) => originals.get(path) !== text));
  const expected = new Map([...after].map(([path, text]) => [path, { sha: gitBlobSha(text), created: base.get(path) === null }]));
  return { base, after, expected };
}

// One commit on top of the default branch, changing exactly the approved files from exactly the approved starting point.
async function checkBranch(client: PrClient, repo: Repo, defaultBranch: string, tip: string, approved: Approved): Promise<void> {
  const commit = (await client.git.getCommit({ ...repo, commit_sha: tip })).data;
  const parent = commit.parents.length === 1 ? commit.parents[0]?.sha : undefined;
  if (!parent) throw new Dead(PR_MESSAGES.branchChanged);
  const compare = (await client.repos.compareCommitsWithBasehead({ ...repo, basehead: `${defaultBranch}...${tip}` })).data;
  if (!holdsOnlyApproved(compare, approved.expected)) throw new Dead(PR_MESSAGES.branchChanged);
  for (const path of approved.expected.keys()) {
    const before = await fileAt(client, repo, path, parent);
    if ((before?.sha ?? null) !== (approved.base.get(path)?.sha ?? null)) throw new Dead(PR_MESSAGES.branchChanged);
  }
}

// The file's permissions on the default branch, so the commit never changes them. A link or a submodule is refused: writing a plain
// file over it would be a change the founder never saw.
async function modeOf(client: PrClient, repo: Repo, rootTree: string, path: string): Promise<"100644" | "100755"> {
  let tree = rootTree;
  const parts = path.split("/");
  for (const [index, name] of parts.entries()) {
    const entry = (await client.git.getTree({ ...repo, tree_sha: tree })).data.tree.find((item) => item.path === name);
    if (!entry?.sha) break;
    if (entry.mode === "120000" || entry.mode === "160000") throw new Dead(PR_MESSAGES.notRebuilt);
    if (index === parts.length - 1) return entry.mode === "100755" ? "100755" : "100644";
    tree = entry.sha;
  }
  return "100644";
}

const findPulls = async (client: PrClient, repo: Repo, branch: string): Promise<PullData | null> => {
  const { data } = await client.pulls.list({ ...repo, head: `${repo.owner}:${branch}`, state: "all", per_page: 10 });
  const ours = data.filter((pull) => pull.head.ref === branch && pull.head.repo !== null && sameRepo(pull.head.repo.full_name, `${repo.owner}/${repo.repo}`));
  return ours.find((pull) => pull.state === "open") ?? ours[0] ?? null;
};

async function record(deps: PrDeps, branch: string, pull: PullData): Promise<OpenPrResult> {
  const url = safePrUrl(pull.html_url);
  if (!url) throw new Later(PR_MESSAGES.refused);
  try {
    await deps.markOpened({ branch, prNumber: pull.number, prUrl: url });
    // Somebody may have merged or closed it before we could write it down.
    if (pull.state === "closed") await deps.setState(pull.merged_at ? "merged" : "closed");
  } catch (error) {
    console.warn(`[fix-pr] could not record the pull request: ${error instanceof Error ? error.name : "unknown"}`);
    throw new Later(PR_MESSAGES.notSaved);
  }
  return { ok: true, url };
}

async function run(deps: PrDeps, context: PrContext, installationId: number, signal: AbortSignal): Promise<OpenPrResult> {
  const { fix, finding, app } = context;

  const installation = await deps.installation(installationId, signal);
  if (installation.permissions.contents !== "write" || installation.permissions.pull_requests !== "write") {
    return { ok: false, needs: "permissions", url: installation.settingsUrl, message: PR_MESSAGES.permissions };
  }

  if (!fix.repoFullName) throw new Dead(PR_MESSAGES.noRepo);
  if (!sameRepo(fix.repoFullName, app.repoFullName)) throw new Dead(PR_MESSAGES.repoChanged);
  const { baseSha, patchSha256 } = fix;
  if (!baseSha || !patchSha256 || fix.edits.length === 0) throw new Dead(PR_MESSAGES.notRebuilt);
  const repo = repoOf(app.repoFullName);

  const client = await deps.client(installationId, signal);
  const live = await orMissing(client.repos.get(repo));
  if (live === null) throw new Dead(PR_MESSAGES.repoGone);
  // GitHub answers an old name with the renamed repo.
  if (!sameRepo(live.full_name, fix.repoFullName)) throw new Dead(PR_MESSAGES.repoChanged);

  // GitHub's default branch now, not our saved copy: the founder may have switched it.
  const defaultBranch = live.default_branch;
  const approved = await rebuildApproved(client, repo, { ...fix, baseSha, patchSha256 });
  const branch = branchName(finding.ruleId, fix.id);
  if (!branch.startsWith(BRANCH_PREFIX) || branch === defaultBranch) throw new Dead(PR_MESSAGES.notRebuilt);

  try {
    await deps.claim();
  } catch (error) {
    console.warn(`[fix-pr] could not claim the fix: ${error instanceof Error ? error.name : "unknown"}`);
    throw new Later(PR_MESSAGES.notClaimed); // discarded since we read it, or the database did not answer
  }
  signal.throwIfAborted();

  // A pull request from an earlier try is reused, whatever happened to it since. Never a second one.
  const existing = await findPulls(client, repo, branch);
  if (existing) {
    if (existing.state === "open") {
      if (existing.base.ref !== defaultBranch) throw new Dead(PR_MESSAGES.branchChanged);
      await checkBranch(client, repo, defaultBranch, existing.head.sha, approved);
    }
    return record(deps, branch, existing);
  }

  // 409 is GitHub's answer for an empty repository.
  const head = await orMissing(client.git.getRef({ ...repo, ref: `heads/${defaultBranch}` })).then(
    (ref) => ref?.object.sha,
    (error: unknown) => {
      if (statusOf(error) === 409) return undefined;
      throw error;
    },
  );
  if (!head) throw new Later(PR_MESSAGES.noDefaultBranch);
  for (const [path, base] of approved.base) {
    const now = await fileAt(client, repo, path, head);
    if ((now?.sha ?? null) !== (base?.sha ?? null)) throw new Dead(PR_MESSAGES.stale, "stale");
  }

  const branchTip = async () => (await orMissing(client.git.getRef({ ...repo, ref: `heads/${branch}` })))?.object.sha ?? null;
  let tip = await branchTip();
  if (tip === null) {
    const headTree = (await client.git.getCommit({ ...repo, commit_sha: head })).data.tree.sha;
    const entries: { path: string; mode: "100644" | "100755"; type: "blob"; sha: string }[] = [];
    const modes = new Map<string, "100644" | "100755">();
    for (const path of approved.after.keys()) modes.set(path, await modeOf(client, repo, headTree, path)); // all checked before any write
    for (const [path, text] of approved.after) {
      const mode = modes.get(path) ?? "100644";
      signal.throwIfAborted();
      const blob = (await client.git.createBlob({ ...repo, content: text, encoding: "utf-8" })).data;
      entries.push({ path, mode, type: "blob", sha: blob.sha });
    }
    signal.throwIfAborted();
    const tree = (await client.git.createTree({ ...repo, base_tree: headTree, tree: entries })).data;
    signal.throwIfAborted();
    const commit = (await client.git.createCommit({ ...repo, message: commitMessage(finding.title, { isPublic: !live.private }), tree: tree.sha, parents: [head] })).data;
    signal.throwIfAborted();
    try {
      await client.git.createRef({ ...repo, ref: `refs/heads/${branch}`, sha: commit.sha });
    } catch (error) {
      if (statusOf(error) !== 422) throw error;
      tip = await branchTip(); // another tab made the branch a moment ago: it has to pass the same check
      if (tip === null) throw new Later(PR_MESSAGES.branchRefused);
    }
  }
  if (tip !== null) await checkBranch(client, repo, defaultBranch, tip, approved);

  signal.throwIfAborted();
  let pull: PullData;
  try {
    const options = { isPublic: !live.private };
    const body = buildPrBody({ baseSha, patchSha256, note: fix.note, checks: fix.checks }, finding, finding.proof, options);
    pull = (await client.pulls.create({ ...repo, title: prTitle(finding.title, options), head: branch, base: defaultBranch, body })).data;
  } catch (error) {
    if (statusOf(error) !== 422) throw error;
    const other = await findPulls(client, repo, branch);
    if (!other) throw new Later(PR_MESSAGES.refused);
    pull = other;
  }
  return record(deps, branch, pull);
}

// GitHub took longer than the limit. Only thrown in `rethrow` mode (the workflow decides to try again).
export class PrTimeoutError extends Error {
  constructor() {
    super("GitHub took too long.");
    this.name = "PrTimeoutError";
  }
}

// `rethrow`: for the workflow. An unexpected error (GitHub down, rate limit, our database, a timeout) is thrown AS IT IS, so the
// workflow can read its status and decide: retry, wait or give up. Without it (the button) the same error becomes a sentence for the
// person. A fix that cannot become a pull request any more (`Dead`) is failed here in both modes.
export async function openPrWith(deps: PrDeps, options: { timeoutMs?: number; rethrow?: boolean } = {}): Promise<OpenPrResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooSlow = new Promise<OpenPrResult>((resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      if (options.rethrow) reject(new PrTimeoutError());
      else resolve({ ok: false, message: PR_MESSAGES.slow });
    }, options.timeoutMs ?? OPEN_PR_TIMEOUT_MS);
  });

  const attempt = async (): Promise<OpenPrResult> => {
    let settingsUrl: string | null = null;
    try {
      const context = await deps.load();
      if (!context) return { ok: false, message: PR_MESSAGES.notFound };
      const opened = safePrUrl(context.fix.prUrl);
      if (context.fix.status === "opened" && opened) return { ok: true, url: opened };
      if (context.fix.status !== "approved") return { ok: false, message: PR_MESSAGES.notApproved };
      const { installationId } = context;
      if (installationId === null) return { ok: false, message: PR_MESSAGES.reconnect };
      const remembering: PrDeps = {
        ...deps,
        installation: async (id, signal) => {
          const found = await deps.installation(id, signal);
          settingsUrl = found.settingsUrl;
          return found;
        },
      };
      return await run(remembering, context, installationId, controller.signal);
    } catch (error) {
      if (error instanceof Later) return { ok: false, message: error.message };
      if (error instanceof Dead) {
        try {
          await deps.fail(error.message, error.status);
        } catch (inner) {
          console.warn(`[fix-pr] could not mark the fix failed: ${inner instanceof Error ? inner.name : "unknown"}`);
        }
        return { ok: false, message: error.message };
      }
      if (controller.signal.aborted) {
        if (options.rethrow) throw new PrTimeoutError();
        return { ok: false, message: PR_MESSAGES.slow };
      }
      if (notAllowed(error)) return { ok: false, needs: "permissions", url: settingsUrl, message: PR_MESSAGES.permissions };
      if (options.rethrow) throw error;
      // Our own database, not GitHub. Its message is ours: the operation and a database code, never data.
      if (error instanceof Error && error.name === "FixDbError") {
        console.warn(`[fix-pr] open failed: ${error.message}`);
        return { ok: false, message: PR_MESSAGES.database };
      }
      const info = explainGitHubError(error);
      console.warn(`[fix-pr] open failed: ${describeForLog(info)} name=${error instanceof Error ? error.name : "unknown"}`);
      return { ok: false, message: info.kind === "rate_limit" ? info.message : PR_MESSAGES.unreachable };
    }
  };

  return Promise.race([attempt(), tooSlow]).finally(() => clearTimeout(timer));
}

export type RefreshResult = { ok: true; state: "opened" | "merged" | "closed" } | { ok: false; message: string };

const REFRESH_FAILED = "We couldn't check GitHub just now. Try again in a moment.";

// Copies what GitHub says about an open pull request. Reads only.
export async function refreshPrWith(deps: PrDeps, signal: AbortSignal): Promise<RefreshResult> {
  try {
    const context = await deps.load();
    const fix = context?.fix;
    if (!context || !fix || fix.status !== "opened" || !fix.prNumber || !fix.repoFullName) return { ok: false, message: "There is no open pull request to check." };
    if (context.installationId === null) return { ok: false, message: PR_MESSAGES.reconnect };
    const client = await deps.client(context.installationId, signal);
    const { data } = await client.pulls.get({ ...repoOf(fix.repoFullName), pull_number: fix.prNumber });
    const state = data.merged ? "merged" : data.state === "closed" ? "closed" : "opened";
    await deps.setState(state);
    return { ok: true, state };
  } catch (error) {
    console.warn(`[fix-pr] refresh failed: ${describeForLog(explainGitHubError(error))} name=${error instanceof Error ? error.name : "unknown"}`);
    return { ok: false, message: REFRESH_FAILED };
  }
}

export type FreshResult = { ok: true } | { ok: false; message: string };

// "Did the founder's code change since this fix was made?" Read only, so the workflow can show it as its own step and fail early.
// For every file the fix touches, the file on the default branch must be the same as at the commit the fix was made from. If not, the
// fix is `stale` and nobody can open a pull request from it. A pull request that is already open is fine (nothing to check).
// openPrWith checks the same thing again right before it writes, because time passes between the two steps.
// GitHub errors are thrown as they are (the workflow reads their status); a fix that can never be opened is failed here.
export async function checkFreshWith(deps: PrDeps, options: { timeoutMs?: number } = {}): Promise<FreshResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? OPEN_PR_TIMEOUT_MS);
  try {
    const context = await deps.load();
    if (!context) return { ok: false, message: PR_MESSAGES.notFound };
    const { fix, app, installationId } = context;
    if (fix.status === "opened") return { ok: true };
    if (fix.status !== "approved") return { ok: false, message: PR_MESSAGES.notApproved };
    // Like openPrWith: no connection is not the end of the fix. It stays approved and the person is told to reconnect.
    if (installationId === null) return { ok: false, message: PR_MESSAGES.reconnect };
    if (!fix.repoFullName) throw new Dead(PR_MESSAGES.noRepo);
    if (!sameRepo(fix.repoFullName, app.repoFullName)) throw new Dead(PR_MESSAGES.repoChanged);
    if (!fix.baseSha || fix.edits.length === 0) throw new Dead(PR_MESSAGES.notRebuilt);
    const repo = repoOf(app.repoFullName);

    const client = await deps.client(installationId, controller.signal);
    const live = await orMissing(client.repos.get(repo));
    if (live === null) throw new Dead(PR_MESSAGES.repoGone);
    if (!sameRepo(live.full_name, fix.repoFullName)) throw new Dead(PR_MESSAGES.repoChanged);

    const head = (await orMissing(client.git.getRef({ ...repo, ref: `heads/${live.default_branch}` })))?.object.sha;
    if (!head) throw new Later(PR_MESSAGES.noDefaultBranch);
    for (const path of new Set(fix.edits.map((edit) => edit.path))) {
      controller.signal.throwIfAborted();
      const [then, now] = [await fileAt(client, repo, path, fix.baseSha), await fileAt(client, repo, path, head)];
      if ((now?.sha ?? null) !== (then?.sha ?? null)) throw new Dead(PR_MESSAGES.stale, "stale");
    }
    return { ok: true };
  } catch (error) {
    if (error instanceof Later) throw new Error(error.message);
    if (error instanceof Dead) {
      try {
        await deps.fail(error.message, error.status);
      } catch (inner) {
        console.warn(`[fix-pr] could not mark the fix failed: ${inner instanceof Error ? inner.name : "unknown"}`);
      }
      return { ok: false, message: error.message };
    }
    if (controller.signal.aborted) throw new PrTimeoutError();
    // "Resource not accessible by integration": a missing permission, which a retry never fixes. The fix stays approved.
    if (notAllowed(error)) return { ok: false, message: PR_MESSAGES.permissions };
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
