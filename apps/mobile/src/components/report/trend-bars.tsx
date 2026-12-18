import { cleanTrend, scoreBand, trendSummary, type ReportV1 } from "@repo/ai/shared";
import { Text, View } from "react-native";
import { shortDay } from "@/lib/report-format";

const MAX_BARS = 8; // more would be too thin to read on a phone
const BAR_HEIGHT = 96;

// Full class names (Tailwind can't see names built from strings). Same bands as the score card.
const BAR_COLOR = { unknown: "bg-muted", risky: "bg-critical", needs_work: "bg-high", ready: "bg-success" } as const;

// The score over time as a row of plain bars (no chart library). One audit is not a trend yet, and the card says when it will show.
export function TrendBars({ trend }: { trend: ReportV1["trend"] }) {
  const points = cleanTrend(trend).slice(-MAX_BARS);
  const summary = trendSummary(trend);

  if (!summary) {
    return (
      <View className="gap-2 rounded-xl border border-border bg-card p-4">
        <Text accessibilityRole="header" className="text-sm font-semibold text-muted-foreground">
          Your trend
        </Text>
        <Text className="text-base text-card-foreground">Your trend shows after the next audit.</Text>
      </View>
    );
  }

  const spoken = points.map((point) => `${shortDay(point.at)}: ${point.score}`).join(", ");
  return (
    <View accessible accessibilityLabel={`Score trend, ${summary.from} to ${summary.to} since your first audit, ${summary.spanWords}. ${spoken}`} className="gap-3 rounded-xl border border-border bg-card p-4">
      <Text accessibilityRole="header" className="text-sm font-semibold text-muted-foreground">
        Your trend
      </Text>
      <Text className="text-base text-card-foreground">
        <Text className="font-bold">{`${summary.from} → ${summary.to}`}</Text>
        {` since your first audit (${summary.spanWords})`}
      </Text>
      <View style={{ height: BAR_HEIGHT + 18 }} className="flex-row items-end gap-2">
        {points.map((point) => (
          <View key={point.scanId} className="flex-1 items-center justify-end gap-1">
            <Text className="text-xs font-semibold text-foreground">{point.score}</Text>
            <View style={{ height: Math.max(4, (point.score / 100) * BAR_HEIGHT) }} className={`w-full rounded-t-md ${BAR_COLOR[scoreBand(point.score)]}`} />
          </View>
        ))}
      </View>
      <View className="flex-row justify-between">
        <Text className="text-xs text-muted-foreground">{shortDay(points[0]?.at ?? "")}</Text>
        <Text className="text-xs text-muted-foreground">{shortDay(points[points.length - 1]?.at ?? "")}</Text>
      </View>
    </View>
  );
}
