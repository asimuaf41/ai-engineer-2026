// The two read-only GitHub reads a fix needs, at ONE exact commit. Pure apart from the client it is given, so tests use a fake one.
// Only `getContent` is ever called: nothing here can write to a repository.
import { MAX_FILE_BYTES, RepoReadError } from "./repo-errors.ts";

export type ContentsClient = {
  rest: { repos: { getContent(args: { owner: string; repo: string; path: string; ref: string }): Promise<{ data: unknown }> } };
};

const COMMIT_SHA = /^[0-9a-f]{40}$/;
const REPO_NAME = /^([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})$/;
const MIGRATIONS_FOLDER = "supabase/migrations";

const statusOf = (error: unknown): number | undefined =>
  typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : undefined;

// The answer of GitHub for a path, or null when the path does not exist at that commit.
async function getContent(client: ContentsClient, repoFullName: string, path: string, sha: string): Promise<unknown> {
  const repo = REPO_NAME.exec(repoFullName);
  if (!repo || !COMMIT_SHA.test(sha)) throw new RepoReadError();
  try {
    const { data } = await client.rest.repos.getContent({ owner: repo[1] as string, repo: repo[2] as string, path, ref: sha });
    return data;
  } catch (error) {
    if (statusOf(error) === 404) return null;
    throw new RepoReadError(statusOf(error));
  }
}

type Entry = { type?: unknown; size?: unknown; content?: unknown; path?: unknown };

// The text of one file at one commit, at most 300 KB. null = the file does not exist at that commit.
export async function readTextAtSha(client: ContentsClient, repoFullName: string, path: string, sha: string): Promise<string | null> {
  const data = await getContent(client, repoFullName, path, sha);
  if (data === null) return null;
  if (typeof data !== "object" || Array.isArray(data)) throw new RepoReadError();
  const file = data as Entry;
  if (file.type !== "file" || typeof file.content !== "string" || typeof file.size !== "number" || file.size > MAX_FILE_BYTES) throw new RepoReadError();
  const text = Buffer.from(file.content, "base64").toString("utf8");
  if (Buffer.byteLength(text, "utf8") > MAX_FILE_BYTES) throw new RepoReadError();
  return text;
}

// The paths of the .sql files in supabase/migrations/ at one commit, oldest first. No folder = no migrations.
export async function listMigrationPaths(client: ContentsClient, repoFullName: string, sha: string): Promise<string[]> {
  const data = await getContent(client, repoFullName, MIGRATIONS_FOLDER, sha);
  if (data === null) return [];
  if (!Array.isArray(data)) throw new RepoReadError();
  return (data as Entry[])
    .flatMap((entry) => (entry.type === "file" && typeof entry.path === "string" && entry.path.endsWith(".sql") ? [entry.path] : []))
    .sort();
}
