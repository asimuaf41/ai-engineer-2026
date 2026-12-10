// The branch Shipwright pushes to, and the git facts we compare it with. Pure.
import { createHash } from "node:crypto";

export const BRANCH_PREFIX = "shipwright/fix-";
const MAX_AFTER_PREFIX = 60; // the database allows only a-z, 0-9 and "-", at most 60 characters after the prefix

// shipwright/fix-<rule id, dots and underscores as dashes>-<first 8 of the fix id>
export function branchName(ruleId: string, fixId: string): string {
  const id = fixId.slice(0, 8).toLowerCase();
  const rule = ruleId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, MAX_AFTER_PREFIX - id.length - 1)
    .replace(/^-+|-+$/g, "");
  return `${BRANCH_PREFIX}${rule ? `${rule}-` : ""}${id}`;
}

// The id git gives a file with this content, so we can compare without downloading anything.
export function gitBlobSha(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

export type ComparedFile = { filename: string; sha: string | null; status: string };

// Does the branch hold exactly the approved change, and nothing else? `expected` maps each path to the blob it must have.
export function holdsOnlyApproved(
  compare: { ahead_by: number; files?: ComparedFile[] },
  expected: ReadonlyMap<string, { sha: string; created: boolean }>,
): boolean {
  const files = compare.files ?? [];
  if (compare.ahead_by !== 1 || files.length !== expected.size) return false;
  return files.every((file) => {
    const want = expected.get(file.filename);
    return want !== undefined && file.sha === want.sha && file.status === (want.created ? "added" : "modified");
  });
}
