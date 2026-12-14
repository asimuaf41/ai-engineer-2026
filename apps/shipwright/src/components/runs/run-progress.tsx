"use client";

// The live card on the Audit page (Day 19): a progress bar, the steps in order, the time so far, and a small "Live" dot.
// It draws what useRunProgress read from the database. The AI checks are grouped, because they run at the same time.
import { duration, ease } from "@repo/ui/lib/motion";
import { cn } from "@repo/ui/lib/utils";
import { BanIcon, CircleAlertIcon, CircleCheckIcon, CircleDashedIcon, CircleXIcon, LoaderCircleIcon, MinusCircleIcon } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import type { StopAction } from "@/lib/audit/view-model";
import { announcement, elapsedLabel, fixCardTitle, groupSteps, isFinal, progressPercent, stepNote, type RunSnapshot, type RunStepRow } from "@/lib/runs/progress";
import { StopAuditButton } from "./stop-audit-button";
import { POLL_EVERY_MS, useRunProgress } from "./use-run-progress";

function StepIcon({ status }: { status: RunStepRow["status"] }) {
  const base = "size-5 shrink-0";
  switch (status) {
    case "running":
      return <LoaderCircleIcon aria-hidden className={cn(base, "animate-spin text-primary motion-reduce:animate-none")} />;
    case "retrying":
      return <CircleAlertIcon aria-hidden className={cn(base, "text-amber-700 dark:text-amber-400")} />;
    case "done":
      return <CircleCheckIcon aria-hidden className={cn(base, "text-success")} />;
    case "failed":
      return <CircleXIcon aria-hidden className={cn(base, "text-destructive")} />;
    case "skipped":
      return <MinusCircleIcon aria-hidden className={cn(base, "text-muted-foreground")} />;
    case "canceled":
      return <BanIcon aria-hidden className={cn(base, "text-muted-foreground")} />;
    case "queued":
      return <CircleDashedIcon aria-hidden className={cn(base, "text-muted-foreground")} />;
  }
}

const STATUS_WORD: Record<RunStepRow["status"], string> = {
  queued: "Waiting",
  running: "Working",
  retrying: "Trying again",
  done: "Done",
  failed: "Couldn't check this time",
  skipped: "Skipped",
  canceled: "Stopped",
};

function StepRow({ step }: { step: RunStepRow }) {
  const note = stepNote(step);
  return (
    <li className="flex min-w-0 items-start gap-3">
      <StepIcon status={step.status} />
      <div className="min-w-0 flex-1">
        <p className={cn("[overflow-wrap:anywhere]", step.status === "queued" ? "text-muted-foreground" : "font-medium")}>
          {step.label}
          {/* The icon alone is not enough for a screen reader or for colour-blind people: the state is also said in words. */}
          <span className="sr-only"> ({STATUS_WORD[step.status]})</span>
        </p>
        {note ? <p className={cn("text-sm [overflow-wrap:anywhere]", step.status === "retrying" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>{note}</p> : null}
      </div>
    </li>
  );
}

function Bar({ percent, label }: { percent: number; label: string }) {
  // Only the width moves. With "reduce motion" on, it jumps (the provider's setting does not cover width).
  const reduce = useReducedMotion();
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-2 w-full overflow-hidden rounded-full bg-muted">
      <motion.div className="h-full rounded-full bg-primary" initial={false} animate={{ width: `${percent}%` }} transition={reduce ? { duration: 0 } : { duration: duration.slow, ease: ease.out }} />
    </div>
  );
}

// Time so far. It starts empty and fills in after the page loads, so the server and the browser never disagree about "now".
function Elapsed({ snapshot }: { snapshot: RunSnapshot }) {
  const [now, setNow] = useState<number | null>(null);
  const running = snapshot.scan.status === "running";
  useEffect(() => {
    setNow(Date.now());
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  // The screen reader does NOT hear this clock (it is outside the polite region).
  return <span className="tabular-nums">{now === null ? "" : elapsedLabel(snapshot.scan.startedAt, now, snapshot.scan.finishedAt)}</span>;
}

// kind "scan": an audit, with a Stop button. kind "fix": making a fix and opening its pull request (no Stop: a fix costs cents).
// A fix has two jobs on one list of steps. `only` shows just the steps of one of them, and `title` names it.
// `onEnd` is told once the run is over (the page asks the server for the final state by itself, so this is only for a parent's own state).
type Props = { slug: string; kind?: "scan" | "fix"; id: string; initial: RunSnapshot; stop?: StopAction; preview?: boolean; only?: readonly string[]; title?: string; onEnd?: () => void };

export function RunProgress({ slug, kind = "scan", id, initial, stop, preview = false, only, title, onEnd }: Props) {
  const { snapshot: all, live, polling, timedOut, failedToRead, liveOff, refetch } = useRunProgress({ slug, kind, id, initial, frozen: preview });
  // The same list object on every draw while nothing changed: the "what changed" check below compares it by reference.
  const onlyKey = only?.join(",");
  const steps = useMemo(() => (onlyKey === undefined ? all.steps : all.steps.filter((step) => onlyKey.split(",").includes(step.step))), [all.steps, onlyKey]);
  const snapshot = useMemo(() => ({ ...all, steps }), [all, steps]);
  const items = groupSteps(snapshot.steps);
  const percent = progressPercent(snapshot);
  const ended = isFinal(snapshot.scan.status);
  useEffect(() => {
    if (ended && !preview) onEnd?.();
  }, [ended, preview, onEnd]);

  // "Adjusting state while rendering": say what changed since the last look. Only step changes, never a tick of the clock.
  const [seen, setSeen] = useState(snapshot.steps);
  const [message, setMessage] = useState("");
  if (seen !== snapshot.steps) {
    setSeen(snapshot.steps);
    const text = announcement(seen, snapshot.steps);
    if (text) setMessage(text);
  }
  // Clear the announcement after a while, so the same words can be announced again later.
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 5000);
    return () => clearTimeout(timer);
  }, [message]);

  return (
    <section aria-labelledby="progress-title" className="flex min-w-0 flex-col gap-4 rounded-2xl border bg-card p-4 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="progress-title" className="text-lg font-semibold">
            {title ?? (kind === "fix" ? fixCardTitle(snapshot.steps) : snapshot.scan.status === "queued" ? "Getting ready" : "Checking your code")}
          </h2>
          {kind === "scan" ? (
            <p className="text-sm text-muted-foreground">
              Time so far: <Elapsed snapshot={snapshot} />
            </p>
          ) : null}
        </div>
        <div className="shrink-0">
          {kind === "scan" && stop ? <StopAuditButton slug={slug} scanId={id} stop={stop} onDone={() => void refetch()} /> : null}
        </div>
      </div>

      <Bar percent={percent} label={kind === "fix" ? "Fix progress" : "Audit progress"} />

      {kind === "scan" && snapshot.scan.status === "queued" ? <p className="text-sm text-muted-foreground">Waiting to start. If another audit of your workspace is running, this one starts right after it.</p> : null}

      <p aria-live="polite" className="sr-only">
        {message}
      </p>

      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Getting the list of steps ready…</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {items.map((item) =>
            item.kind === "step" ? (
              <StepRow key={item.step.step} step={item.step} />
            ) : (
              <li key="agents" className="flex min-w-0 flex-col gap-3 rounded-xl border bg-background p-3">
                <p className="text-sm font-medium">{item.title}</p>
                <ul className="flex flex-col gap-3">
                  {item.steps.map((step) => (
                    <StepRow key={step.step} step={step} />
                  ))}
                </ul>
              </li>
            ),
          )}
        </ol>
      )}

      {failedToRead ? (
        <p role="alert" className="text-sm text-destructive">
          We couldn’t refresh this just now. We’ll try again.
        </p>
      ) : null}

      <div className="flex flex-col gap-1 border-t pt-3 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
        <p>You can close this tab. We’ll keep going.</p>
        <p className="flex items-center gap-2">
          <span aria-hidden className={cn("size-2 rounded-full", live ? "bg-success" : "bg-amber-600 dark:bg-amber-400")} />
          {preview ? "Preview (fake data)" : live ? "Live" : timedOut ? "Stopped updating. Refresh the page to check." : polling ? (liveOff ? `Live updates are off (checking every ${POLL_EVERY_MS / 1000} s)` : `Reconnecting… (checking every ${POLL_EVERY_MS / 1000} s)`) : "Connecting…"}
        </p>
      </div>
    </section>
  );
}
