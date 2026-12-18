import { DEMO_ISSUES, type Severity } from "@repo/ai/shared";
import { Link, Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Linking, Pressable, ScrollView, Text, View } from "react-native";
import { SeverityBadge } from "@/components/severity-badge";
import { WithExpertPill } from "@/components/with-expert-pill";
import { WEB_URL } from "@/lib/env";
import { AREA_LABEL, CATEGORY_LABEL, STATUS_LABEL } from "@/lib/labels";
import { getLastReport } from "@/lib/report";
import { placeLabel } from "@/lib/report-format";
import { useIssueStatus } from "@/lib/triage-store";

function InfoCard({ heading, body }: { heading: string; body: string }) {
  return (
    <View className="gap-2 rounded-xl border border-border bg-card p-4">
      <Text accessibilityRole="header" className="text-sm font-semibold text-muted-foreground">
        {heading}
      </Text>
      <Text className="text-base text-card-foreground">{body}</Text>
    </View>
  );
}

// What this screen draws. A Day 11 demo issue has everything (and can be triaged); a problem that only exists in the report has the
// report's own words: no "How to fix" text, and nothing to triage.
type View_ = { id: string; severity: Severity; title: string; file: string; summary: string; fix: string | null; meta: string; triage: boolean };

export default function IssueDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const demo = DEMO_ISSUES.find((item) => item.id === id);
  const fromReport = demo ? undefined : getLastReport()?.open.find((item) => item.id === id);
  const status = useIssueStatus(id);
  const router = useRouter();
  const [openFailed, setOpenFailed] = useState(false);

  const issue: View_ | undefined = demo
    ? { id: demo.id, severity: demo.severity, title: demo.title, file: demo.file, summary: demo.summary, fix: demo.fix, meta: `${CATEGORY_LABEL[demo.category]} · ${STATUS_LABEL[status ?? demo.status]}`, triage: true }
    : fromReport
      ? { id: fromReport.id, severity: fromReport.severity, title: fromReport.title, file: placeLabel(fromReport), summary: fromReport.summary, fix: null, meta: `${AREA_LABEL[fromReport.area]} · Open`, triage: false }
      : undefined;

  if (!issue) {
    return (
      <View className="flex-1 items-center justify-center gap-3 p-6">
        <Text accessibilityRole="header" className="text-lg font-semibold text-foreground">
          Issue not found
        </Text>
        <Text className="text-center text-muted-foreground">{`There is no issue called "${id}".`}</Text>
        <Link href="/issues" asChild>
          <Pressable accessibilityRole="link" hitSlop={12} className="active:opacity-70">
            <Text className="font-semibold text-brand">Back to all issues</Text>
          </Pressable>
        </Link>
      </View>
    );
  }

  // The web table searches titles (not ids), so the title is what finds this issue there.
  const dashboardUrl = `${WEB_URL}/dashboard/issues?q=${encodeURIComponent(issue.title)}`;

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerClassName="gap-4 p-4">
      <Stack.Screen options={{ title: issue.id }} />

      <View className="gap-3">
        <View className="flex-row items-center justify-between gap-2">
          <SeverityBadge severity={issue.severity} />
          <Text className="text-xs text-muted-foreground">{issue.meta}</Text>
        </View>
        <Text accessibilityRole="header" className="text-2xl font-bold text-foreground">
          {issue.title}
        </Text>
        {issue.file ? <Text className="text-sm text-muted-foreground">{issue.file}</Text> : null}
        {issue.triage && status === "escalated" ? <WithExpertPill /> : null}
      </View>

      <InfoCard heading={"What's wrong"} body={issue.summary} />
      {issue.fix ? <InfoCard heading="How to fix it" body={issue.fix} /> : null}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open in web dashboard"
        accessibilityHint="Opens this issue in your browser"
        onPress={() => {
          setOpenFailed(false);
          Linking.openURL(dashboardUrl).catch(() => setOpenFailed(true));
        }}
        className="items-center rounded-xl bg-primary px-4 py-3 active:opacity-70"
      >
        <Text className="text-base font-semibold text-primary-foreground">Open in web dashboard</Text>
      </Pressable>
      {issue.triage ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Triage"
        accessibilityHint="Opens the triage options"
        hitSlop={8}
        onPress={() => router.push({ pathname: "/triage/[id]", params: { id: issue.id } })}
        className="items-center rounded-xl border border-border bg-card px-4 py-3 active:opacity-70"
      >
        <Text className="text-base font-semibold text-foreground">Triage</Text>
      </Pressable>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Ask about this issue"
        accessibilityHint="Opens Ask Shipwright with a question about this issue"
        hitSlop={8}
        onPress={() =>
          router.push({
            pathname: "/ask",
            params: { q: `Why is ${issue.id} "${issue.title}" a problem and how do I fix it?` },
          })
        }
        className="items-center rounded-xl border border-border bg-card px-4 py-3 active:opacity-70"
      >
        <Text className="text-base font-semibold text-foreground">Ask about this issue</Text>
      </Pressable>
      {openFailed ? (
        <Text accessibilityRole="alert" className="text-center text-sm text-critical">
          Couldn&apos;t open the browser. Try again.
        </Text>
      ) : null}
    </ScrollView>
  );
}
