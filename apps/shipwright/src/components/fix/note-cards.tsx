import { Badge } from "@repo/ui/components/badge";
import { Card, CardContent, CardHeader } from "@repo/ui/components/card";
import type { ReactNode } from "react";
import type { FixNote, FixRisk } from "@/lib/fix/types";
import { RISK_LABEL, riskReason } from "@/lib/fix/view-model";
import { CopyButton } from "./copy-button";
import { SetupChecklist } from "./setup-checklist";

function NoteCard({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {extra}
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-2 text-sm [overflow-wrap:anywhere]">{children}</CardContent>
    </Card>
  );
}

// The plain-English half of the page, in the order a founder asks: what was wrong, what changes, how risky, what to do, how to check,
// how to go back. Every sentence is printed as text.
export function NoteCards({ note, risk }: { note: FixNote; risk: FixRisk | null }) {
  return (
    <div className="flex flex-col gap-3">
      <NoteCard title="What was wrong">
        <p>{note.whatWasWrong}</p>
      </NoteCard>
      <NoteCard title="What this changes">
        <p>{note.whatWeChanged}</p>
      </NoteCard>
      <NoteCard title="Risk" extra={risk ? <Badge variant={risk === "low" ? "success" : risk}>{RISK_LABEL[risk]}</Badge> : null}>
        <p>{riskReason(note.risk)}</p>
      </NoteCard>
      <NoteCard title="Before you merge">{note.setupSteps.length > 0 ? <SetupChecklist steps={note.setupSteps} /> : <p>Nothing to do first.</p>}</NoteCard>
      <NoteCard title="How to test">
        {note.howToTest.length > 0 ? (
          <ol className="flex list-decimal flex-col gap-1 pl-5">
            {note.howToTest.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        ) : (
          <p>No test steps were saved.</p>
        )}
      </NoteCard>
      <NoteCard title="How to undo">
        <p>{note.howToUndo}</p>
        {note.undoSql ? (
          <>
            <pre role="group" aria-label="Undo SQL" tabIndex={0} className="max-w-full overflow-x-auto rounded-md border bg-muted/50 p-3 font-mono text-xs leading-5">
              <code>{note.undoSql}</code>
            </pre>
            <CopyButton text={note.undoSql} label="Copy the undo SQL" />
          </>
        ) : null}
      </NoteCard>
    </div>
  );
}
