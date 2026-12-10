// Reads what a fix needs from the founder's repo through the GitHub App installation. READ ONLY: no GitHub write API is called here.
// (Template fixes take the migration SQL from the code index of the scanned commit, which is free and is what the rules already saw.
// GitHub is read for files an edit CHANGES, because the diff needs their exact text.)
import "server-only";
import { MAX_FILES_READ, RepoReadError } from "@/lib/fix/repo-errors";
import { listMigrationPaths, readTextAtSha } from "@/lib/fix/repo-read";
import { installationOctokit } from "@/lib/github/app";

// What we need to know about an app to read its repo. Both values come from our database, never from a form.
export type RepoApp = { installationId: number; repoFullName: string };

export async function readFileAtSha(app: RepoApp, path: string, sha: string): Promise<string | null> {
  return readTextAtSha(await installationOctokit(app.installationId), app.repoFullName, path, sha);
}

export async function listMigrations(app: RepoApp, sha: string): Promise<string[]> {
  return listMigrationPaths(await installationOctokit(app.installationId), app.repoFullName, sha);
}

// Reads up to 6 files. Missing files are left out of the map.
export async function readFilesAtSha(app: RepoApp, paths: readonly string[], sha: string): Promise<Map<string, string>> {
  const unique = [...new Set(paths)];
  if (unique.length > MAX_FILES_READ) throw new RepoReadError();
  const client = await installationOctokit(app.installationId);
  const files = new Map<string, string>();
  for (const path of unique) {
    const text = await readTextAtSha(client, app.repoFullName, path, sha);
    if (text !== null) files.set(path, text);
  }
  return files;
}
