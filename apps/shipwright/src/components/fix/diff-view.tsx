"use client";

import { Badge } from "@repo/ui/components/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@repo/ui/components/tabs";
import { cn } from "@repo/ui/lib/utils";
import { diffSummary, parseDiff, showHiddenLines, type DiffFile, type DiffLine } from "@/lib/fix/diff-parse";

// The code changes of one fix. The diff is the founder's code (and may come from an AI), so every line is printed as TEXT (a React
// child). Nothing here ever sets HTML.

const ROW: Record<DiffLine["kind"], string> = { add: "bg-success/12", del: "bg-critical/12", context: "", note: "text-muted-foreground italic" };
const SIGN: Record<DiffLine["kind"], string> = { add: "+", del: "-", context: " ", note: " " };
const SPOKEN: Partial<Record<DiffLine["kind"], string>> = { add: "added: ", del: "removed: " };

const scroller = "max-w-full overflow-x-auto rounded-md border bg-card font-mono text-xs leading-5 outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

function FileLines({ file }: { file: DiffFile }) {
  return (
    <div role="group" aria-label={`Changes in ${file.path}`} tabIndex={0} className={scroller}>
      {/* As wide as the longest line, so the green and red bands reach the end while the box scrolls sideways. */}
      <div className="w-max min-w-full py-1">
        {file.hunks.map((hunk, index) => (
          <div key={index} className={cn(index > 0 && "mt-1 border-t border-dashed pt-1")}>
            {hunk.map((line, at) => (
              <div key={at} className={cn("flex pr-3", ROW[line.kind])}>
                <span aria-hidden className="w-10 shrink-0 pr-2 text-right text-foreground/60 select-none">{line.oldNo}</span>
                <span aria-hidden className="w-10 shrink-0 pr-2 text-right text-foreground/60 select-none">{line.newNo}</span>
                <span aria-hidden className="w-4 shrink-0 select-none">{SIGN[line.kind]}</span>
                {SPOKEN[line.kind] ? <span className="sr-only">{SPOKEN[line.kind]}</span> : null}
                {/* Left to right, in the order the characters are stored: right-to-left letters cannot rearrange how code looks. */}
                <code dir="ltr" className="whitespace-pre [unicode-bidi:bidi-override]">
                  {line.text}
                </code>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

// The file name for a tab. Two files with the same name ("route.ts") also show their folder, so the tabs can be told apart.
function tabLabel(path: string, all: readonly DiffFile[]): string {
  const base = (value: string) => value.split("/").pop() ?? value;
  const name = all.filter((file) => base(file.path) === base(path)).length > 1 ? path.split("/").slice(-2).join("/") : base(path);
  return name.length > 32 ? `${name.slice(0, 14)}…${name.slice(-14)}` : name;
}

export function DiffView({ diff }: { diff: string }) {
  const files = parseDiff(diff);
  // Something we do not understand: show all of it, plain, rather than a tidy part of it.
  if (!files) {
    return (
      <pre role="group" aria-label="The changes, as plain text" tabIndex={0} className={cn(scroller, "p-3")}>
        <code dir="ltr" className="[unicode-bidi:bidi-override]">{showHiddenLines(diff)}</code>
      </pre>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        {diffSummary(files)}
        {files.length > 1 ? ". Open every tab before you decide." : ""}
      </p>
      <Tabs defaultValue="0">
        <TabsList aria-label="Changed files">
          {files.map((file, index) => (
            <TabsTrigger key={index} value={String(index)}>
              {tabLabel(file.path, files)}
              <span className="sr-only"> ({file.path})</span>
            </TabsTrigger>
          ))}
        </TabsList>
        {files.map((file, index) => (
          <TabsContent key={index} value={String(index)} className="flex flex-col gap-2">
            <p className="flex flex-wrap items-center gap-2 text-xs">
              <span className="min-w-0 font-mono [overflow-wrap:anywhere]">{file.path}</span>
              {file.isNew ? <Badge variant="success">new file</Badge> : null}
              <span className="text-muted-foreground">
                +{file.added} -{file.removed}
              </span>
            </p>
            <FileLines file={file} />
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}
