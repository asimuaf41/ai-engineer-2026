// Applies a list of edits to files that are held in memory, and makes the diff a founder reviews. Pure: nothing is written to disk.
//
//   replace  the text in `find` must be in the file EXACTLY ONCE (0 or 2+ is an error that names the file)
//   create   the path must not exist yet
import { createTwoFilesPatch, structuredPatch } from "diff";
import type { FixEdit } from "./types.ts";

export type ApplyStats = { filesChanged: number; linesAdded: number; linesRemoved: number };
export type ApplyResult = { files: Map<string, string>; diff: string; stats: ApplyStats };
export type ApplyError = { error: string };

const CONTEXT_LINES = 3;
const shorten = (path: string) => (path.length > 120 ? `${path.slice(0, 117)}...` : path);

function occurrences(text: string, find: string): number {
  let count = 0;
  for (let at = text.indexOf(find); at !== -1; at = text.indexOf(find, at + find.length)) count += 1;
  return count;
}

// `files` = the files the edits read (path -> text). It is not changed: the result has its own map with every file the edits touched.
export function applyEdits(files: ReadonlyMap<string, string>, edits: readonly FixEdit[]): ApplyResult | ApplyError {
  const working = new Map<string, string>();
  const touched: string[] = [];
  const current = (path: string) => working.get(path) ?? files.get(path);

  for (const edit of edits) {
    const path = shorten(edit.path);
    if (edit.kind === "create") {
      if (current(edit.path) !== undefined) return { error: `We can't create "${path}": a file with that name already exists.` };
      working.set(edit.path, edit.replace);
    } else {
      const before = current(edit.path);
      if (before === undefined) return { error: `We can't change "${path}": we could not read that file.` };
      if (edit.find === undefined || edit.find === "") return { error: `We can't change "${path}": the edit does not say which text to replace.` };
      const count = occurrences(before, edit.find);
      if (count !== 1) {
        return { error: `We can't change "${path}": the text to replace was found ${count} times, and it must be found exactly once.` };
      }
      working.set(edit.path, before.replace(edit.find, () => edit.replace));
    }
    if (!touched.includes(edit.path)) touched.push(edit.path);
  }

  const parts: string[] = [];
  const stats: ApplyStats = { filesChanged: 0, linesAdded: 0, linesRemoved: 0 };
  for (const path of touched) {
    const before = files.get(path);
    const after = working.get(path) ?? "";
    if (before === after) continue;
    const oldName = before === undefined ? "/dev/null" : `a/${path}`;
    parts.push(createTwoFilesPatch(oldName, `b/${path}`, before ?? "", after, undefined, undefined, { context: CONTEXT_LINES }));
    const patch = structuredPatch(oldName, `b/${path}`, before ?? "", after, undefined, undefined, { context: CONTEXT_LINES });
    for (const hunk of patch.hunks) {
      for (const line of hunk.lines) {
        if (line.startsWith("+")) stats.linesAdded += 1;
        else if (line.startsWith("-")) stats.linesRemoved += 1;
      }
    }
    stats.filesChanged += 1;
  }
  if (stats.filesChanged === 0) return { error: "These edits do not change anything." };

  return { files: working, diff: parts.join("\n"), stats };
}

export const isApplyError = (result: ApplyResult | ApplyError): result is ApplyError => "error" in result;
