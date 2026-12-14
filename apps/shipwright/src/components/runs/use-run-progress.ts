"use client";

// The live progress of one run (Day 19). Three rules:
//  1. The first data comes from the server (`initial`), so the page is right on the first paint, after a reload, and with no JavaScript delay.
//  2. A realtime message is only a NUDGE. On ANY message we read run_steps + the scan again from the database (as the signed-in person,
//     so the database rules decide what is visible). We never put the message content on the screen.
//  (kind "scan" = an audit, kind "fix" = making a fix and opening its pull request. A fix has its own statuses: see fixRunStatus.)
//  3. If realtime is not open, we ask the database every 5 s. We stop when the run is over, or after 15 minutes, or when the page closes.
import { useRealtime } from "inngest/react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { runChannel } from "@/inngest/channels";
import { getRunToken } from "@/lib/realtime/token";
import { fixRunStatus, isFinal, toScanStatus, toStepStatus, type RunSnapshot } from "@/lib/runs/progress";
import { createClient } from "@/lib/supabase/client";

export const POLL_EVERY_MS = 5000;
export const POLL_STOP_AFTER_MS = 15 * 60 * 1000;

export type RunProgressState = {
  snapshot: RunSnapshot;
  live: boolean; // realtime is open: no polling
  polling: boolean; // realtime is not open and we are asking every 5 s
  timedOut: boolean; // we stopped asking after 15 minutes
  failedToRead: boolean; // the last read from the database failed
  liveOff: boolean; // realtime could not start (no token): we only ask every 5 s
  refetch: () => Promise<void>; // read the database now (after a Stop, for example)
};

// `frozen` is for the design preview only (fake data, no database): it shows `initial` and never listens or asks.
export function useRunProgress({ slug, kind, id, initial, frozen = false }: { slug: string; kind: "scan" | "fix"; id: string; initial: RunSnapshot; frozen?: boolean }): RunProgressState {
  const router = useRouter();
  const [snapshot, setSnapshot] = useState(initial);
  const [failedToRead, setFailedToRead] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [liveOff, setLiveOff] = useState(false);
  const final = isFinal(snapshot.scan.status) || frozen;

  // Only the newest answer counts: an older, slower read must never overwrite a newer one.
  const latest = useRef(0);
  const refreshed = useRef(false);
  const refetch = useCallback(async () => {
    if (frozen) return; // the design preview has no database
    const ticket = ++latest.current;
    try {
      const db = createClient();
      const stepsQuery = db.from("run_steps").select("step, label, position, status, detail, attempt");
      const [steps, run] = await Promise.all([
        (kind === "scan" ? stepsQuery.eq("scan_id", id) : stepsQuery.eq("fix_id", id)).order("position", { ascending: true }),
        kind === "scan"
          ? db.from("scans").select("status, started_at, finished_at").eq("id", id).maybeSingle()
          : db.from("fix_prs").select("status, created_at").eq("id", id).maybeSingle(),
      ]);
      if (ticket !== latest.current) return;
      if (steps.error || run.error || !run.data) {
        setFailedToRead(true);
        return;
      }
      const rows = steps.data.map((step) => ({ step: step.step, label: step.label, position: step.position, status: toStepStatus(step.status), detail: step.detail, attempt: step.attempt }));
      const row = run.data;
      setFailedToRead(false);
      setSnapshot({
        scan:
          "started_at" in row
            ? { status: toScanStatus(row.status), startedAt: row.started_at, finishedAt: row.finished_at }
            : { status: fixRunStatus(row.status, rows), startedAt: "created_at" in row ? row.created_at : null, finishedAt: null },
        steps: rows,
      });
    } catch {
      if (ticket === latest.current) setFailedToRead(true);
    }
  }, [id, kind, frozen]);

  // Realtime: only listens while the run is going. A failed token (not signed in, not our workspace) just means "not live": we poll.
  const channel = runChannel({ kind, id });
  const { connectionStatus, messages } = useRealtime({
    channel,
    topics: ["changed"],
    // A token that can't be minted (signed out, another workspace) turns realtime off for this card: it is not retried in a loop, and the
    // 5-second check below keeps the page right.
    token: async () => {
      try {
        return await getRunToken(slug, kind, id);
      } catch (error) {
        setLiveOff(true);
        throw error;
      }
    },
    enabled: !final && !liveOff,
  });
  const open = connectionStatus === "open" && !frozen;

  // ANY message means "read again" (the content is never used).
  const messageCount = messages.all.length;
  useEffect(() => {
    if (messageCount > 0) void refetch();
  }, [messageCount, refetch]);

  // One read as soon as realtime opens (it may have missed what happened before), so a gap can never stay.
  useEffect(() => {
    if (open && !final) void refetch();
  }, [open, final, refetch]);

  // Fallback: ask every 5 s while realtime is NOT open. Stops when the run is over or after 15 minutes. Cleaned up on unmount.
  const polling = !open && !final && !timedOut;
  // The 15 minutes count from the FIRST time we polled, so a flaky connection that opens and drops can't poll for ever.
  const pollStart = useRef<number | null>(null);
  useEffect(() => {
    if (!polling) return;
    pollStart.current ??= Date.now();
    const timer = setInterval(() => {
      if (Date.now() - (pollStart.current ?? Date.now()) >= POLL_STOP_AFTER_MS) {
        clearInterval(timer);
        setTimedOut(true);
        return;
      }
      void refetch();
    }, POLL_EVERY_MS);
    return () => clearInterval(timer);
  }, [polling, refetch]);

  // When the run ends, the results are drawn by the server: ask for the page ONCE (this is not polling).
  useEffect(() => {
    if (final && !frozen && !refreshed.current) {
      refreshed.current = true;
      router.refresh();
    }
  }, [final, frozen, router]);

  return { snapshot, live: open && !final, polling, timedOut, failedToRead, liveOff, refetch };
}
