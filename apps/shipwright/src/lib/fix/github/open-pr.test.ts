import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyEdits, isApplyError } from "../apply.ts";
import type { FixEdit } from "../types.ts";
import { branchName, gitBlobSha } from "./branch.ts";
import { checkFreshWith, openPrWith, PR_MESSAGES, PrTimeoutError, refreshPrWith, type PrClient, type PrContext, type PrDeps, type PullData } from "./open-pr-core.ts";
import { buildPrBody, PR_FOOTER, prTitle, commitMessage } from "./pr-body.ts";

const PATH = "src/app/api/webhook/route.ts";
const BEFORE = "export async function POST(req: Request) {\n  const event = await req.json();\n  return Response.json(event);\n}\n";
const EDITS: FixEdit[] = [{ path: PATH, kind: "replace", find: "await req.json()", replace: "await verified(req)" }];
const BASE = "a".repeat(40);
const FIX_ID = "1234abcd-0000-4000-8000-000000000000";
const BRANCH = branchName("webhook.no_signature", FIX_ID);

function approvedHash(edits: FixEdit[], files: Record<string, string>): string {
  const applied = applyEdits(new Map(Object.entries(files)), edits);
  if (isApplyError(applied)) throw new Error(applied.error);
  return createHash("sha256").update(applied.diff, "utf8").digest("hex");
}

const failure = (status: number, message = "boom") => Object.assign(new Error(message), { status });
const sha = (seed: string) => createHash("sha1").update(seed).digest("hex");

type Commit = { files: Map<string, string>; parents: string[] };
type World = {
  commits: Map<string, Commit>;
  refs: Map<string, string>;
  pulls: PullData[];
  writes: { call: string; args: Record<string, unknown> }[];
  isPrivate: boolean;
  fullName: string;
  bodies: string[];
  defaultBranch: string;
  modes: Map<string, string>;
};

function world(): World {
  const base = { files: new Map([[PATH, BEFORE]]), parents: [] };
  return { commits: new Map([[BASE, base]]), refs: new Map([["heads/main", BASE]]), pulls: [], writes: [], isPrivate: true, fullName: "acme/notes", bodies: [], defaultBranch: "main", modes: new Map() };
}

// A new commit on main, on top of what is there now.
function pushToMain(w: World, files: Record<string, string>): void {
  const head = w.refs.get("heads/main") as string;
  const next = sha(`main-${w.commits.size}`);
  w.commits.set(next, { files: new Map([...(w.commits.get(head) as Commit).files, ...Object.entries(files)]), parents: [head] });
  w.refs.set("heads/main", next);
}

const ancestors = (w: World, from: string): string[] => [from, ...(w.commits.get(from)?.parents.flatMap((parent) => ancestors(w, parent)) ?? [])];

function fakeClient(w: World): PrClient {
  const blobs = new Map<string, string>();
  const trees = new Map<string, Map<string, string>>(); // tree sha -> all files (for a root tree)
  const commit = (id: string) => {
    const found = w.commits.get(id);
    if (!found) throw failure(404);
    return found;
  };
  const resolve = (ref: string) => w.refs.get(`heads/${ref}`) ?? ref;
  const record = (call: string, args: Record<string, unknown>) => w.writes.push({ call, args });
  return {
    repos: {
      get: async () => ({ data: { full_name: w.fullName, private: w.isPrivate, default_branch: w.defaultBranch } }),
      getContent: async ({ path, ref }) => {
        const text = commit(resolve(ref)).files.get(path);
        if (text === undefined) throw failure(404);
        return { data: { type: "file", sha: gitBlobSha(text), content: Buffer.from(text).toString("base64"), encoding: "base64" } };
      },
      compareCommitsWithBasehead: async ({ basehead }) => {
        const [base, tip] = basehead.split("...") as [string, string];
        const inBase = new Set(ancestors(w, resolve(base)));
        const ahead = ancestors(w, tip).filter((id) => !inBase.has(id));
        const mergeBase = ancestors(w, tip).find((id) => inBase.has(id)) as string;
        const old = commit(mergeBase).files;
        const files = [...commit(tip).files]
          .filter(([path, text]) => old.get(path) !== text)
          .map(([path, text]) => ({ filename: path, sha: gitBlobSha(text), status: old.has(path) ? "modified" : "added" }));
        return { data: { ahead_by: ahead.length, files } };
      },
    },
    git: {
      getRef: async ({ ref }) => {
        const found = w.refs.get(ref);
        if (!found) throw failure(404);
        return { data: { object: { sha: found } } };
      },
      getCommit: async ({ commit_sha }) => {
        const found = commit(commit_sha);
        const tree = sha(`tree-of-${commit_sha}`);
        trees.set(tree, found.files);
        return { data: { tree: { sha: tree }, parents: found.parents.map((parent) => ({ sha: parent })) } };
      },
      getTree: async ({ tree_sha }) => {
        const [root, prefix = ""] = tree_sha.split("|") as [string, string?];
        const names = new Map<string, { path: string; mode: string; sha: string }>();
        for (const path of (trees.get(root) as Map<string, string>).keys()) {
          if (!path.startsWith(prefix)) continue;
          const name = path.slice(prefix.length).split("/")[0] as string;
          names.set(name, { path: name, mode: w.modes.get(`${prefix}${name}`) ?? "100644", sha: `${root}|${prefix}${name}/` });
        }
        return { data: { tree: [...names.values()] } };
      },
      createBlob: async (args) => {
        record("createBlob", args);
        const id = gitBlobSha(args.content);
        blobs.set(id, args.content);
        return { data: { sha: id } };
      },
      createTree: async (args) => {
        record("createTree", args);
        const files = new Map(trees.get(args.base_tree));
        for (const entry of args.tree) files.set(entry.path, blobs.get(entry.sha) as string);
        const id = sha(`new-tree-${w.writes.length}`);
        trees.set(id, files);
        return { data: { sha: id } };
      },
      createCommit: async (args) => {
        record("createCommit", args);
        const id = sha(`commit-${w.writes.length}`);
        w.commits.set(id, { files: trees.get(args.tree) as Map<string, string>, parents: args.parents });
        return { data: { sha: id } };
      },
      createRef: async (args) => {
        record("createRef", args);
        const name = args.ref.replace(/^refs\//, "");
        if (w.refs.has(name)) throw failure(422, "Reference already exists");
        w.refs.set(name, args.sha);
        return { data: {} };
      },
    },
    pulls: {
      list: async () => ({ data: w.pulls }),
      get: async ({ pull_number }) => ({ data: w.pulls.find((pull) => pull.number === pull_number) as PullData }),
      create: async (args) => {
        record("pulls.create", args);
        if (w.pulls.some((pull) => pull.head.ref === args.head && pull.state === "open")) throw failure(422, "A pull request already exists");
        const pull: PullData = {
          number: w.pulls.length + 1,
          html_url: `https://github.com/acme/notes/pull/${w.pulls.length + 1}`,
          state: "open",
          head: { ref: args.head, sha: w.refs.get(`heads/${args.head}`) as string, repo: { full_name: w.fullName } },
          base: { ref: args.base },
        };
        w.bodies.push(args.body);
        w.pulls.push(pull);
        return { data: pull };
      },
    },
  };
}

type Saved = { context: PrContext; failed: { message: string; status: string }[]; states: string[] };

function saved(): Saved {
  return {
    failed: [],
    states: [],
    context: {
      fix: { id: FIX_ID, status: "approved", repoFullName: "acme/notes", baseSha: BASE, edits: EDITS, patchSha256: approvedHash(EDITS, { [PATH]: BEFORE }), note: null, checks: null, prNumber: null, prUrl: null },
      finding: { title: "The webhook does not check who is calling", ruleId: "webhook.no_signature", path: PATH, line: 2, proof: null },
      app: { repoFullName: "acme/notes", defaultBranch: "main" },
      installationId: 7,
    },
  };
}

function deps(w: World, db: Saved, override: Partial<PrDeps> = {}, client = fakeClient(w)): PrDeps {
  return {
    load: async () => db.context,
    installation: async () => ({ permissions: { contents: "write", pull_requests: "write" }, settingsUrl: "https://github.com/settings/installations/7" }),
    client: async () => client,
    markOpened: async ({ prNumber, prUrl }) => {
      db.context = { ...db.context, fix: { ...db.context.fix, status: "opened", prNumber, prUrl } };
    },
    claim: async () => {},
    setState: async (state) => void db.states.push(state),
    fail: async (message, status) => void db.failed.push({ message, status }),
    ...override,
  };
}

const count = (w: World, call: string) => w.writes.filter((write) => write.call === call).length;

test("the branch name fits what the database allows, also with underscores and long rule ids", () => {
  assert.equal(BRANCH, "shipwright/fix-webhook-no-signature-1234abcd");
  for (const rule of ["webhook.no_signature", "ai.no_max_tokens", "x".repeat(90), "Weird..Rule__", ""]) {
    assert.match(branchName(rule, FIX_ID), /^shipwright\/fix-[a-z0-9-]{4,60}$/, rule);
  }
});

test("(a) happy path: exactly one createRef and one pull request, with no author set", async () => {
  const w = world();
  const db = saved();
  const result = await openPrWith(deps(w, db));
  assert.deepEqual(result, { ok: true, url: "https://github.com/acme/notes/pull/1" });
  assert.equal(count(w, "createRef"), 1);
  assert.equal(count(w, "pulls.create"), 1);
  assert.equal(db.context.fix.status, "opened");
  const commit = w.writes.find((write) => write.call === "createCommit")?.args ?? {};
  assert.deepEqual(commit.parents, [BASE]);
  assert.equal("author" in commit, false);
  assert.equal("committer" in commit, false);
  assert.equal(commit.message, "fix: The webhook does not check who is calling (Shipwright)");
  assert.match(w.commits.get(w.refs.get(`heads/${BRANCH}`) as string)?.files.get(PATH) ?? "", /await verified\(req\)/);
});

test("(b) run twice, also after losing the record: still one pull request", async () => {
  const w = world();
  const db = saved();
  const approved = db.context;
  await openPrWith(deps(w, db));
  assert.equal((await openPrWith(deps(w, db))).ok, true);
  db.context = approved; // as if we crashed before saving it
  assert.equal((await openPrWith(deps(w, db))).ok, true);
  assert.equal(w.pulls.length, 1);
  assert.equal(count(w, "createRef"), 1);
  assert.equal(count(w, "pulls.create"), 1);
});

test("two tabs at the same moment make one pull request", async () => {
  const w = world();
  const [one, two] = [saved(), saved()];
  const results = await Promise.all([openPrWith(deps(w, one)), openPrWith(deps(w, two))]);
  assert.equal(w.pulls.length, 1);
  assert.deepEqual(results.map((result) => result.ok), [true, true]);
});

test("a pull request merged or closed before we saved it is recorded, not made again", async () => {
  for (const merged of [true, false]) {
    const w = world();
    const db = saved();
    const approved = db.context;
    await openPrWith(deps(w, db));
    w.pulls[0] = { ...(w.pulls[0] as PullData), state: "closed", merged_at: merged ? "2026-12-09T00:00:00Z" : null };
    pushToMain(w, { [PATH]: "changed since\n" });
    db.context = approved;
    assert.equal((await openPrWith(deps(w, db))).ok, true);
    assert.deepEqual(db.states, [merged ? "merged" : "closed"]);
    assert.equal(count(w, "pulls.create"), 1);
    assert.deepEqual(db.failed, []);
  }
});

test("(c) the file changed on main: stale, and nothing is written", async () => {
  const w = world();
  pushToMain(w, { [PATH]: `// edited\n${BEFORE}` });
  const db = saved();
  const result = await openPrWith(deps(w, db));
  assert.deepEqual(result, { ok: false, message: PR_MESSAGES.stale });
  assert.deepEqual(db.failed, [{ message: PR_MESSAGES.stale, status: "stale" }]);
  assert.equal(w.writes.length, 0);
});

test("a file the fix would create now exists: stale, nothing written", async () => {
  const w = world();
  const create: FixEdit[] = [{ path: "src/lib/verify.ts", kind: "create", replace: "export const ok = true;\n" }];
  const db = saved();
  db.context.fix.edits = create;
  db.context.fix.patchSha256 = approvedHash(create, {});
  pushToMain(w, { "src/lib/verify.ts": "mine\n" });
  await openPrWith(deps(w, db));
  assert.equal(db.failed[0]?.status, "stale");
  assert.equal(w.writes.length, 0);
});

test("changes to other files on main do not matter, and the commit sits on today's head", async () => {
  const w = world();
  pushToMain(w, { "README.md": "hello\n" });
  const head = w.refs.get("heads/main") as string;
  assert.equal((await openPrWith(deps(w, saved()))).ok, true);
  assert.deepEqual(w.writes.find((write) => write.call === "createCommit")?.args.parents, [head]);
});

test("edits that do not give the approved diff are never written", async () => {
  const w = world();
  const db = saved();
  db.context.fix.edits = [{ path: PATH, kind: "replace", find: "await req.json()", replace: "await somethingElse(req)" }];
  const result = await openPrWith(deps(w, db));
  assert.deepEqual(result, { ok: false, message: PR_MESSAGES.notRebuilt });
  assert.equal(w.writes.length, 0);
});

test("(d) no write ever targets the default branch", async () => {
  const w = world();
  const db = saved();
  await openPrWith(deps(w, db));
  for (const write of w.writes.filter((item) => item.call === "createRef")) assert.match(String(write.args.ref), /^refs\/heads\/shipwright\/fix-/);
  assert.equal(w.refs.get("heads/main"), BASE);
  const source = ["open-pr-core.ts", "branch.ts"].map((name) => readFileSync(new URL(name, import.meta.url), "utf8")).join("\n");
  assert.doesNotMatch(source, /updateRef|deleteRef|createOrUpdateFileContents|deleteFile|\.merge\(|force\s*:/);
});

test("(e) 403 not accessible, or a missing permission: needs-permission, and the fix stays approved", async () => {
  const w = world();
  const missing = saved();
  const short = await openPrWith(deps(w, missing, { installation: async () => ({ permissions: { contents: "read" }, settingsUrl: "https://github.com/settings/installations/7" }) }));
  assert.deepEqual(short, { ok: false, needs: "permissions", url: "https://github.com/settings/installations/7", message: PR_MESSAGES.permissions });

  const client = fakeClient(w);
  client.git.createBlob = async () => {
    throw failure(403, "Resource not accessible by integration - https://docs.github.com/rest");
  };
  const db = saved();
  const refused = await openPrWith(deps(w, db, {}, client));
  assert.equal(refused.ok === false && refused.needs, "permissions");
  assert.equal(refused.ok === false && /https/.test(refused.message), false);
  assert.deepEqual([...missing.failed, ...db.failed], []);
  assert.equal(w.writes.length, 0);
});

test("a changed repo, an old fix without a repo, and a repo we can't see all fail with our own words", async () => {
  const changed = saved();
  changed.context.app.repoFullName = "acme/other";
  const old = saved();
  old.context.fix.repoFullName = null;
  const gone = saved();
  const w = world();
  const client = fakeClient(w);
  client.repos.get = async () => {
    throw failure(404, "Not Found - https://api.github.com/secret");
  };
  assert.equal((await openPrWith(deps(w, changed))).ok, false);
  assert.equal((await openPrWith(deps(w, old))).ok, false);
  assert.equal((await openPrWith(deps(w, gone, {}, client))).ok, false);
  assert.equal(changed.failed[0]?.message, PR_MESSAGES.repoChanged);
  assert.equal(old.failed[0]?.message, PR_MESSAGES.noRepo);
  assert.equal(gone.failed[0]?.message, PR_MESSAGES.repoGone);
  assert.equal(w.writes.length, 0);
});

test("a branch somebody else added to is not used", async () => {
  const w = world();
  const db = saved();
  const approved = db.context;
  await openPrWith(deps(w, db, { markOpened: async () => Promise.reject(new Error("database down")) }));
  const tip = w.refs.get(`heads/${BRANCH}`) as string;
  const extra = sha("extra");
  w.commits.set(extra, { files: new Map([...(w.commits.get(tip) as Commit).files, ["evil.ts", "steal()\n"]]), parents: [tip] });
  w.refs.set(`heads/${BRANCH}`, extra);
  w.pulls = [];
  db.context = approved;
  const result = await openPrWith(deps(w, db));
  assert.deepEqual(result, { ok: false, message: PR_MESSAGES.branchChanged });
  assert.equal(count(w, "pulls.create"), 1); // only the first try
});

test("a network error after createRef: retrying reuses the branch", async () => {
  const w = world();
  const db = saved();
  const client = fakeClient(w);
  const create = client.pulls.create;
  client.pulls.create = async () => {
    throw new Error("socket hang up");
  };
  const first = await openPrWith(deps(w, db, {}, client));
  assert.deepEqual(first, { ok: false, message: PR_MESSAGES.unreachable });
  assert.deepEqual(db.failed, []);
  client.pulls.create = create;
  assert.equal((await openPrWith(deps(w, db, {}, client))).ok, true);
  assert.equal(count(w, "createRef"), 1);
  assert.equal(w.pulls.length, 1);
});

test("the whole run has a time limit, and nothing more is written after it", async () => {
  const w = world();
  const db = saved();
  const client = fakeClient(w);
  const createBlob = client.git.createBlob;
  client.git.createBlob = async (args) => {
    await new Promise((resolve) => setTimeout(resolve, 60));
    return createBlob(args);
  };
  assert.deepEqual(await openPrWith(deps(w, db, {}, client), { timeoutMs: 20 }), { ok: false, message: PR_MESSAGES.slow });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(count(w, "createTree"), 0);
  assert.equal(count(w, "createRef"), 0);
});

test("only an approved fix, with a GitHub connection, goes anywhere", async () => {
  const w = world();
  const waiting = saved();
  waiting.context.fix.status = "awaiting_approval";
  const unlinked = saved();
  unlinked.context.installationId = null;
  assert.deepEqual(await openPrWith(deps(w, waiting)), { ok: false, message: PR_MESSAGES.notApproved });
  assert.deepEqual(await openPrWith(deps(w, unlinked)), { ok: false, message: PR_MESSAGES.reconnect });
  assert.equal(w.writes.length, 0);
});

test("refresh copies what GitHub says, and nothing else", async () => {
  const w = world();
  const db = saved();
  await openPrWith(deps(w, db));
  const signal = new AbortController().signal;
  assert.deepEqual(await refreshPrWith(deps(w, db), signal), { ok: true, state: "opened" });
  w.pulls[0] = { ...(w.pulls[0] as PullData), state: "closed", merged: true };
  assert.deepEqual(await refreshPrWith(deps(w, db), signal), { ok: true, state: "merged" });
  w.pulls[0] = { ...(w.pulls[0] as PullData), state: "closed", merged: false };
  assert.deepEqual(await refreshPrWith(deps(w, db), signal), { ok: true, state: "closed" });
  assert.deepEqual(db.states, ["opened", "merged", "closed"]);
});

const FIX = {
  baseSha: BASE,
  patchSha256: "f".repeat(64),
  checks: { applies: true, parses: true, ruleRerun: "n/a" as const, flags: [] },
  note: {
    whatWasWrong: "Anyone can send fake payments.",
    whatWeChanged: "We check the signature.",
    risk: "Medium: payments stop if the secret is missing.",
    howToTest: ["Send a fake event and expect 400."],
    howToUndo: "Revert this pull request.",
    setupSteps: ["Add STRIPE_WEBHOOK_SECRET in Vercel."],
  },
};
const FINDING = { title: "The webhook does not check who is calling", ruleId: "webhook.no_signature", path: PATH, line: 2 };
const PROOF = { summary: "A request with no signature was accepted.", at: "2026-12-08T10:00:00Z" };

test("the body has every section, and a public repo gets no proof and no test steps", () => {
  const body = buildPrBody(FIX, FINDING, PROOF, { isPublic: false });
  for (const heading of ["What was wrong", "What this PR changes", "Before you merge", "How to test", "Risk", "How to undo", "Technical details"]) assert.match(body, new RegExp(heading));
  assert.match(body, /- \[ \] Add STRIPE\\_WEBHOOK\\_SECRET in Vercel\./);
  assert.match(body, /Proof \(2026-12-08\): A request with no signature was accepted\./);
  assert.ok(body.includes(`\`${PATH}:2\``) && body.includes(BASE) && body.endsWith(PR_FOOTER));

  const open = buildPrBody(FIX, FINDING, PROOF, { isPublic: true });
  assert.doesNotMatch(open, /fake payments|no signature was accepted|Send a fake event|Proof|check the signature|payments stop|api\/webhook|no_signature/i);
  assert.match(open, /Add STRIPE/);
  assert.match(open, /This repository is public/);
});

test("repo text and AI text cannot mention, close issues, link, draw HTML or show a key", () => {
  const key = ["sk", "live", "a1B2c3D4e5F6g7H8i9J0k1L2"].join("_");
  const evil = `@octocat fixes #12 GH-3 acme/x#4 <details><summary>x</summary> [click](https://evil.test) ![t](http://evil.test/p) www.evil.test ${key}\n# big`;
  const body = buildPrBody({ ...FIX, note: { ...FIX.note, whatWasWrong: evil, setupSteps: [evil], undoSql: "drop x; ```\n@octocat" } }, { ...FINDING, title: evil, path: "a`b @octocat.ts" }, { summary: evil, at: PROOF.at }, { isPublic: false });
  const prose = body.replace(/````[\s\S]*?````/g, "").replace(/`[^`\n]*`/g, "");
  assert.doesNotMatch(prose, /@octocat|#12|#4|GH-3|<summary>x|:\/\/evil|www\.evil|(?<!\\)\[click/);
  assert.equal(body.includes(key), false);
  assert.match(body, /````sql/);
  for (const text of [prTitle(evil, { isPublic: false }), commitMessage(evil, { isPublic: false })]) {
    assert.doesNotMatch(text, /@octocat|#12|:\/\/evil|\n/);
    assert.equal(text.includes(key), false);
  }
});

test("on a public repo the title and commit message say nothing about the problem", async () => {
  const w = world();
  w.isPrivate = false;
  await openPrWith(deps(w, saved()));
  assert.equal(w.writes.find((write) => write.call === "createCommit")?.args.message, "fix: suggested change (Shipwright)");
  assert.equal(w.writes.find((write) => write.call === "pulls.create")?.args.title, "Shipwright: suggested fix");
  assert.doesNotMatch(w.bodies[0] ?? "", /webhook|who is calling/i);
});

test("a fix discarded in the meantime is claimed by nobody: nothing is written", async () => {
  const w = world();
  const db = saved();
  const result = await openPrWith(deps(w, db, { claim: async () => Promise.reject(new Error("not approved")) }));
  assert.deepEqual(result, { ok: false, message: PR_MESSAGES.notClaimed });
  assert.equal(w.writes.length, 0);
  assert.deepEqual(db.failed, []);
});

test("the claim comes before the first write", async () => {
  const w = world();
  let writesAtClaim = -1;
  await openPrWith(deps(w, saved(), { claim: async () => void (writesAtClaim = w.writes.length) }));
  assert.equal(writesAtClaim, 0);
  assert.ok(w.writes.length > 0);
});

test("the founder switched the default branch: the new one is checked and targeted", async () => {
  const w = world();
  w.defaultBranch = "develop";
  w.refs.set("heads/develop", BASE);
  assert.equal((await openPrWith(deps(w, saved()))).ok, true);
  assert.equal(w.pulls[0]?.base.ref, "develop");
});

test("a branch GitHub refuses to create is said in words, and the fix stays approved", async () => {
  const w = world();
  const db = saved();
  const client = fakeClient(w);
  client.git.createRef = async () => {
    throw failure(422, "Repository rule violations found");
  };
  assert.deepEqual(await openPrWith(deps(w, db, {}, client)), { ok: false, message: PR_MESSAGES.branchRefused });
  assert.deepEqual(db.failed, []);
});

test("a link is never replaced by a plain file", async () => {
  const w = world();
  w.modes.set(PATH, "120000");
  const db = saved();
  assert.deepEqual(await openPrWith(deps(w, db)), { ok: false, message: PR_MESSAGES.notRebuilt });
  assert.equal(w.writes.length, 0);
});

test("a key with an invisible character is still masked, and 'skip ci' does not skip the checks", () => {
  const key = ["sk", "live", "a1B2c3D4e5F6g7H8i9J0k1L2"].join("_");
  for (const hidden of ["\u200b", "\u00ad", "\u0001", "\ufe0f"]) {
    const split = `${key.slice(0, 12)}${hidden}${key.slice(12)}`;
    const text = `${prTitle(split, { isPublic: false })}\n${buildPrBody({ ...FIX, note: { ...FIX.note, whatWasWrong: split, undoSql: split } }, { ...FINDING, path: split }, null, { isPublic: false })}`;
    assert.equal(text.includes(key), false);
  }
  const message = commitMessage("Tidy up [skip ci] [CI SKIP] ***NO_CI*** skip-checks: true", { isPublic: false });
  assert.doesNotMatch(message, /\[skip ci\]|\[ci skip\]|NO_CI|skip-checks/i);
});

test("a database problem is not blamed on GitHub", async () => {
  const w = world();
  const broken = Object.assign(new Error("Fix read fix failed (code 42703)"), { name: "FixDbError" });
  const result = await openPrWith(deps(w, saved(), { load: async () => Promise.reject(broken) }));
  assert.deepEqual(result, { ok: false, message: PR_MESSAGES.database });
  assert.equal(w.writes.length, 0);
});

// ───────────── Day 19, part 4: the workflow's two ways in ─────────────

test("rethrow: the workflow gets GitHub's own error (its status and headers), the button still gets a sentence", async () => {
  const limited = Object.assign(failure(429), { response: { headers: { "retry-after": "42" } } });
  const w = world();
  const broken = (error: unknown) => deps(w, saved(), { client: async () => Promise.reject(error) });
  await assert.rejects(openPrWith(broken(limited), { rethrow: true }), (error: unknown) => error === limited);
  await assert.rejects(openPrWith(broken(failure(502)), { rethrow: true }), (error: unknown) => (error as { status?: number }).status === 502);
  const sentence = await openPrWith(broken(failure(502)));
  assert.equal(sentence.ok, false);
  assert.equal(w.writes.length, 0);
});

test("rethrow: a fix that can never be opened is still failed and returned, not thrown", async () => {
  const w = world();
  pushToMain(w, { [PATH]: `// edited\n${BEFORE}` });
  const db = saved();
  assert.deepEqual(await openPrWith(deps(w, db), { rethrow: true }), { ok: false, message: PR_MESSAGES.stale });
  assert.deepEqual(db.failed, [{ message: PR_MESSAGES.stale, status: "stale" }]);
});

test("rethrow: a missing permission is an answer, not an error (the fix stays approved)", async () => {
  const w = world();
  const db = saved();
  const result = await openPrWith(deps(w, db, { installation: async () => ({ permissions: { contents: "read" }, settingsUrl: null }) }), { rethrow: true });
  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.needs, "permissions");
  assert.deepEqual(db.failed, []);
});

test("rethrow: running out of time is a PrTimeoutError the workflow can retry", async () => {
  const w = world();
  const slow = deps(w, saved(), { load: () => new Promise(() => {}) });
  await assert.rejects(openPrWith(slow, { rethrow: true, timeoutMs: 10 }), PrTimeoutError);
});

test("the stale check: fresh code passes and writes nothing", async () => {
  const w = world();
  pushToMain(w, { "README.md": "other file\n" }); // other files may change
  assert.deepEqual(await checkFreshWith(deps(w, saved())), { ok: true });
  assert.equal(w.writes.length, 0);
});

test("the stale check: a file the fix touches changed, so the fix is failed as stale before anything is written", async () => {
  const w = world();
  pushToMain(w, { [PATH]: `// edited\n${BEFORE}` });
  const db = saved();
  assert.deepEqual(await checkFreshWith(deps(w, db)), { ok: false, message: PR_MESSAGES.stale });
  assert.deepEqual(db.failed, [{ message: PR_MESSAGES.stale, status: "stale" }]);
  assert.equal(w.writes.length, 0);
});

test("the stale check: an open pull request needs none; a GitHub outage is thrown so the workflow retries", async () => {
  const w = world();
  const db = saved();
  db.context = { ...db.context, fix: { ...db.context.fix, status: "opened", prUrl: "https://github.com/acme/notes/pull/1" } };
  assert.deepEqual(await checkFreshWith(deps(w, db)), { ok: true });
  await assert.rejects(checkFreshWith(deps(w, saved(), { client: async () => Promise.reject(failure(503)) })), (error: unknown) => (error as { status?: number }).status === 503);
});

test("the stale check: no connection to GitHub, or a missing permission, says so and leaves the fix approved", async () => {
  const w = world();
  const db = saved();
  db.context = { ...db.context, installationId: null };
  assert.deepEqual(await checkFreshWith(deps(w, db)), { ok: false, message: PR_MESSAGES.reconnect });
  const denied = failure(403, "Resource not accessible by integration");
  const other = saved();
  assert.deepEqual(await checkFreshWith(deps(w, other, { client: async () => Promise.reject(denied) })), { ok: false, message: PR_MESSAGES.permissions });
  assert.deepEqual([...db.failed, ...other.failed], []);
});
