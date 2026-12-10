"use client";

import { Button } from "@repo/ui/components/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@repo/ui/components/dialog";
import { Label } from "@repo/ui/components/label";
import { Textarea } from "@repo/ui/components/textarea";
import { useId, useState, useTransition } from "react";
import { EXPERT_MESSAGE_MAX, EXPERT_MESSAGE_MIN, validateExpertMessage, type ExpertAction } from "@/lib/audit/view-model";

// "Ask an expert" on one finding: a small form in a dialog. The server checks who you are and that the finding is yours again;
// this only asks, and says what went wrong in plain words. The message stays in the box if sending fails, so nothing typed is lost.
export function AskExpertButton({ slug, findingId, title, action, primary = false }: { slug: string; findingId: string; title: string; action: ExpertAction; primary?: boolean }) {
  const fieldId = useId();
  const hintId = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, startTransition] = useTransition();

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      // Closing after a send starts fresh next time; closing while writing keeps the draft.
      if (sent) {
        setSent(false);
        setText("");
      }
      setProblem(null);
    }
  }

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const checked = validateExpertMessage(text);
    if (!checked.ok) {
      setProblem(checked.error);
      return;
    }
    setProblem(null);
    startTransition(async () => {
      const result = await action(slug, findingId, checked.message);
      if (result.ok) setSent(true);
      else setProblem(result.message);
    });
  }

  // While a request is on its way the dialog stays open (Escape and clicks outside do nothing), so the answer always has somewhere to appear.
  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant={primary ? "default" : "ghost"} aria-label={`Ask an expert about: ${title}`}>
          Ask an expert
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Ask an expert</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">About: {title}</DialogDescription>
        </DialogHeader>
        {/* Always in the page, so a screen reader announces the text when it changes. */}
        <p role="status" className="sr-only">
          {sent ? "Sent. Asim will reply within 24 hours." : ""}
        </p>
        {sent ? (
          <div className="flex flex-col gap-4">
            <p className="text-sm">Sent. Asim will reply within 24 hours.</p>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" autoFocus>
                  Close
                </Button>
              </DialogClose>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={send} className="flex flex-col gap-4" noValidate>
            <div className="flex flex-col gap-2">
              <Label htmlFor={fieldId}>What do you need help with?</Label>
              <Textarea id={fieldId} value={text} onChange={(event) => setText(event.target.value)} maxLength={EXPERT_MESSAGE_MAX} rows={5} aria-describedby={hintId} aria-invalid={problem !== null} disabled={pending} />
              <p id={hintId} className="text-xs text-muted-foreground">
                {text.length}/{EXPERT_MESSAGE_MAX} characters (at least {EXPERT_MESSAGE_MIN}). Don’t paste passwords or keys.
              </p>
              {problem ? (
                <p role="alert" className="text-sm text-destructive">
                  {problem}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline" disabled={pending}>
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={pending} aria-busy={pending}>
                {pending ? "Sending…" : "Send"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
