// The Overview's data: loads the report when the screen comes into view, and again on pull-to-refresh.
// One answer for the screen to draw: `state` (see below). The last good report is kept in memory by lib/report.ts, so coming back
// to the tab shows it at once and "loading" (the skeleton) only ever happens the very first time.
import type { ReportV1 } from "@repo/ai/shared";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { fetchReport, getLastReport } from "@/lib/report";

export type ReportState = "loading" | "ready" | "refreshing" | "offline-with-data" | "offline-no-data" | "update_app" | "busy";

type Phase = "loading" | "idle" | "refreshing" | "offline" | "update_app" | "busy";

export type UseReport = {
  state: ReportState;
  report: ReportV1 | null; // the newest report we have, even while offline or busy
  refresh: () => void; // pull-to-refresh, and the Retry buttons
  busyUntil: number | null; // when a "busy" answer says to try again (a Date.now() time)
};

export function useReport(): UseReport {
  const [report, setReport] = useState<ReportV1 | null>(() => getLastReport());
  const [phase, setPhase] = useState<Phase>(() => (getLastReport() ? "idle" : "loading"));
  const [busyUntil, setBusyUntil] = useState<number | null>(null);
  // Every request gets a number. An answer is used only if its number is still the latest: leaving the screen or asking again
  // makes older answers stale, so a slow reply can never overwrite a newer one.
  const latest = useRef(0);
  // While the server says "busy", we keep quiet until the time is up: switching tabs or pulling must not ask again and extend the limit.
  const busyUntilRef = useRef<number | null>(null);
  const controller = useRef<AbortController | null>(null);

  const load = useCallback(async (pulled: boolean) => {
    if (busyUntilRef.current !== null && Date.now() < busyUntilRef.current) return;
    const id = ++latest.current;
    controller.current?.abort();
    const mine = new AbortController();
    controller.current = mine;
    if (pulled) setPhase("refreshing");
    else if (!getLastReport()) setPhase("loading");

    const result = await fetchReport({ signal: mine.signal });
    if (id !== latest.current) return;
    switch (result.kind) {
      case "ready":
        setReport(result.report);
        busyUntilRef.current = null;
        setBusyUntil(null);
        setPhase("idle");
        break;
      case "update_app":
        setPhase("update_app");
        break;
      case "busy":
        busyUntilRef.current = Date.now() + result.retryAfter * 1000;
        setBusyUntil(busyUntilRef.current);
        setPhase("busy");
        break;
      case "offline":
        setPhase("offline");
        break;
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load(false);
      return () => {
        // The screen lost focus: stop the request and ignore its answer.
        latest.current++;
        controller.current?.abort();
      };
    }, [load]),
  );

  const refresh = useCallback(() => void load(true), [load]);

  const state: ReportState =
    phase === "update_app"
      ? "update_app"
      : phase === "busy"
        ? "busy"
        : phase === "offline"
          ? report
            ? "offline-with-data"
            : "offline-no-data"
          : phase === "refreshing"
            ? "refreshing"
            : phase === "loading" || !report
              ? "loading"
              : "ready";

  return { state, report, refresh, busyUntil };
}
