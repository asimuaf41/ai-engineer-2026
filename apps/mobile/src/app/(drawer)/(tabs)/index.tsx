// The Overview: the same founder report as the website, read from the same API with the same contract (ReportV1).
// Today it is the public demo report (no sign-in); Day 26 swaps in the real one. The Issues tab (swipe demo) is separate and unchanged.
import { SCORE_BAND_LABEL, scoreBand, scoreDelta, whyNot100, type ReportV1 } from "@repo/ai/shared";
import { useState } from "react";
import { FlatList, Linking, Pressable, ScrollView, Text, View } from "react-native";
import { FadeInDown, useReducedMotion } from "react-native-reanimated";
import { AnimatedView } from "@/components/animated";
import { AskCard } from "@/components/ask-card";
import { FixedList } from "@/components/report/fixed-list";
import { busyText, BusyCard, NoticeBar, OfflineCard, OverviewSkeleton, UpdateAppScreen, useSecondsLeft } from "@/components/report/overview-states";
import { ReportIssueRow } from "@/components/report/report-issue-row";
import { TrendBars } from "@/components/report/trend-bars";
import { WhyNot100List } from "@/components/report/why-not-100";
import { ScoreCard } from "@/components/score-card";
import { ScreenTitle } from "@/components/screen-title";
import { useReport } from "@/hooks/use-report";
import { WEB_URL } from "@/lib/env";
import { openIssuesText } from "@/lib/labels";
import { deltaLabel, shortDay } from "@/lib/report-format";

const TOP_COUNT = 5;
const MAX_ANIMATED = 6; // more animated rows would feel slow; the rest just appear
const STAGGER_MS = 40;

// "Open the full report on the web". If the browser can't be opened, a calm line says so (never a crash, never the address).
function WebReportLink() {
  const [failed, setFailed] = useState(false);
  return (
    <View className="gap-2">
      <Pressable
        accessibilityRole="link"
        accessibilityLabel="Open the full report on the web"
        accessibilityHint="Opens the sample report in your browser"
        hitSlop={8}
        onPress={() => {
          setFailed(false);
          Linking.openURL(`${WEB_URL}/sample-report`).catch(() => setFailed(true));
        }}
        className="min-h-12 items-center justify-center rounded-xl border border-border bg-card px-4 active:opacity-70"
      >
        <Text className="text-base font-semibold text-brand">Open the full report on the web</Text>
      </Pressable>
      {failed ? (
        <Text accessibilityRole="alert" className="text-center text-sm text-critical">
          Couldn&apos;t open the browser. Try again.
        </Text>
      ) : null}
    </View>
  );
}

function DemoPill() {
  return (
    <View accessible accessibilityLabel="Demo data. This is a sample report, not your app." className="self-start rounded-full bg-muted px-3 py-1">
      <Text className="text-xs font-semibold text-muted-foreground">Demo data</Text>
    </View>
  );
}

function ReportHeader({ report, notice, busy }: { report: ReportV1; notice: string | null; busy: boolean }) {
  const now = report.score.now;
  const band = scoreBand(now);
  const why = whyNot100(report);
  const lastAudit = report.lastAudit ? ` · Last audit ${shortDay(report.lastAudit.finishedAt)}` : "";
  return (
    <View className="gap-4">
      <ScreenTitle>Overview</ScreenTitle>
      <DemoPill />
      {notice ? <NoticeBar text={notice} live={!busy} /> : null}
      <ScoreCard
        score={now}
        startFrom={report.score.previous}
        band={band}
        bandLabel={now === null ? undefined : SCORE_BAND_LABEL[band]}
        deltaText={now === null ? undefined : deltaLabel(scoreDelta(report.score))}
        caption={`${openIssuesText(report.openTotal)}${lastAudit}`}
      />
      <AskCard />
      {why ? <WhyNot100List why={why} /> : null}
      <TrendBars trend={report.trend} />
      {report.open.length > 0 ? (
        <Text accessibilityRole="header" className="text-lg font-semibold text-foreground">
          Top open problems
        </Text>
      ) : null}
    </View>
  );
}

export default function Overview() {
  const { state, report, refresh, busyUntil } = useReport();
  const reduced = useReducedMotion();
  const secondsLeft = useSecondsLeft(state === "busy" ? busyUntil : null);

  // The server answered in a shape this app doesn't know: one calm full screen, nothing else.
  if (state === "update_app") return <UpdateAppScreen />;

  // Nothing to show yet: the first load (skeleton, no spinner), or it failed (offline / busy) before any report came.
  if (!report) {
    return (
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-4 p-4">
        <ScreenTitle>Overview</ScreenTitle>
        {state === "offline-no-data" ? <OfflineCard onRetry={refresh} /> : state === "busy" ? <BusyCard until={busyUntil} onRetry={refresh} /> : <OverviewSkeleton />}
      </ScrollView>
    );
  }

  const notice = state === "offline-with-data" ? "Offline. Showing your last report." : state === "busy" ? busyText(secondsLeft) : null;
  const top = report.open.slice(0, TOP_COUNT);

  return (
    <FlatList
      data={top}
      keyExtractor={(item) => item.id}
      renderItem={({ item, index }) => (
        <AnimatedView entering={reduced || index >= MAX_ANIMATED ? undefined : FadeInDown.delay(index * STAGGER_MS).springify()}>
          <ReportIssueRow item={item} />
        </AnimatedView>
      )}
      ListHeaderComponent={<ReportHeader report={report} notice={notice} busy={state === "busy"} />}
      ListEmptyComponent={
        <View className="items-center rounded-xl border border-border bg-card p-6">
          <Text className="text-center text-muted-foreground">{report.score.now === null ? "Nothing checked yet." : "No open problems. Nice work."}</Text>
        </View>
      }
      ListFooterComponent={
        <View className="gap-4 pt-1">
          {report.openTotal > TOP_COUNT ? <Text className="text-sm text-muted-foreground">{`+${report.openTotal - TOP_COUNT} more open problems on the web report`}</Text> : null}
          <FixedList fixed={report.fixed} />
          <WebReportLink />
        </View>
      }
      refreshing={state === "refreshing"}
      onRefresh={refresh}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-3 p-4"
    />
  );
}
