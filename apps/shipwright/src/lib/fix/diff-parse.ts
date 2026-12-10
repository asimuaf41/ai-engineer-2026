// Reads the unified diff we saved (made by `createTwoFilesPatch` in apply.ts) into files and lines, for the review page. Pure.
//
// The founder approves what they SEE, so this never guesses: anything it does not understand makes it return null, and the page then
// prints the whole diff as plain text instead. It never shows part of a diff as if it were all of it.
// The text is the founder's code: it stays text here and is only ever printed as React children.

export type DiffLine = { kind: "add" | "del" | "context" | "note"; text: string; oldNo: number | null; newNo: number | null };
export type DiffFile = { path: string; isNew: boolean; added: number; removed: number; hunks: DiffLine[][] };

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@$/;
// Characters that are invisible or change the reading order ("Trojan Source"): controls, format characters (bidi marks, zero-width, tag
// characters), line separators and everything Unicode calls "ignorable". Tab is the one exception. A reviewer must see that they are
// there, so they are shown as ⟨U+202E⟩ and not removed.
const HIDDEN = /(?!\t)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

export const showHidden = (text: string): string => text.replace(HIDDEN, (char) => `⟨U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`);

// The same, for text with several lines: the line breaks themselves stay.
export const showHiddenLines = (text: string): string => text.split("\n").map(showHidden).join("\n");

// The two header lines of one file, exactly as apply.ts writes them. A quoted (non-ASCII) name, a deleted file or a rename returns null:
// we do not make these today, and guessing would show the wrong path.
function readHeader(oldLine: string, newLine: string): { path: string; isNew: boolean } | null {
  const before = oldLine.slice(4).replace(/\t$/, "");
  const after = newLine.slice(4).replace(/\t$/, "");
  if (!after.startsWith("b/") || after.includes("\t")) return null;
  const path = after.slice(2);
  if (before === "/dev/null") return { path, isNew: true };
  return before === `a/${path}` ? { path, isNew: false } : null;
}

export function parseDiff(diff: string): DiffFile[] | null {
  const lines = diff.split("\n");
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let hunk: DiffLine[] = [];
  // How many old and new lines the current hunk still has to give. While this is above 0, a line is CONTENT, whatever it looks like:
  // a removed SQL comment "-- x" is written "--- x" and must not be read as a file header.
  let oldLeft = 0;
  let newLeft = 0;
  let oldNo = 0;
  let newNo = 0;

  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? "";

    if (line.startsWith("\\")) {
      if (line !== "\\ No newline at end of file" || !file || hunk.length === 0) return null;
      hunk.push({ kind: "note", text: "No newline at the end of the file", oldNo: null, newNo: null });
      continue;
    }

    if (oldLeft > 0 || newLeft > 0) {
      const mark = line[0];
      // An unchanged Windows line ending is not a change, so it is not marked there. On an added or removed line it IS marked:
      // otherwise a change of line endings looks like two identical lines.
      const text = showHidden(mark === " " ? line.slice(1).replace(/\r$/, "") : line.slice(1));
      if (!file) return null;
      if (mark === "+" && newLeft > 0) {
        hunk.push({ kind: "add", text, oldNo: null, newNo: newNo++ });
        newLeft -= 1;
        file.added += 1;
      } else if (mark === "-" && oldLeft > 0) {
        hunk.push({ kind: "del", text, oldNo: oldNo++, newNo: null });
        oldLeft -= 1;
        file.removed += 1;
      } else if (mark === " " && oldLeft > 0 && newLeft > 0) {
        hunk.push({ kind: "context", text, oldNo: oldNo++, newNo: newNo++ });
        oldLeft -= 1;
        newLeft -= 1;
      } else {
        return null;
      }
      continue;
    }

    const next = lines[at + 1] ?? "";
    if (line.startsWith("--- ") && next.startsWith("+++ ")) {
      const header = readHeader(line, next);
      if (!header) return null;
      file = { path: showHidden(header.path), isNew: header.isNew, added: 0, removed: 0, hunks: [] };
      files.push(file);
      at += 1;
      continue;
    }

    const start = HUNK.exec(line);
    if (start) {
      if (!file) return null;
      oldNo = Number(start[1]);
      oldLeft = Number(start[2] ?? 1);
      newNo = Number(start[3]);
      newLeft = Number(start[4] ?? 1);
      hunk = [];
      file.hunks.push(hunk);
      continue;
    }

    // Between files there is only an empty line or the "====" rule.
    if (line !== "" && !/^=+$/.test(line)) return null;
  }

  if (oldLeft > 0 || newLeft > 0 || files.length === 0 || files.some((item) => item.hunks.length === 0)) return null;
  return files;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// One sentence for screen readers (and anyone in a hurry): "3 lines added in 1 new file".
export function diffSummary(files: readonly DiffFile[]): string {
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  const allNew = files.every((file) => file.isNew);
  const where = count(files.length, allNew ? "new file" : "file");
  if (added > 0 && removed > 0) return `${count(added, "line")} added and ${removed} removed in ${where}`;
  if (removed > 0) return `${count(removed, "line")} removed in ${where}`;
  return `${count(added, "line")} added in ${where}`;
}
