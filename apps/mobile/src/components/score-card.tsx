import type { ScoreBand } from "@repo/ai/shared";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useAnimatedReaction, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { AnimatedView } from "@/components/animated";
import { openIssuesText } from "@/lib/labels";

// Full class names written out so Tailwind can see them (it can't read built-up strings).
function barColor(score: number): string {
  if (score < 50) return "bg-critical";
  if (score < 80) return "bg-medium";
  return "bg-success";
}

// The report's own bands (the same ones the website uses): Risky, Needs work, Ready.
const BAND_BAR: Record<ScoreBand, string> = { unknown: "bg-muted", risky: "bg-critical", needs_work: "bg-high", ready: "bg-success" };
const BAND_TEXT: Record<ScoreBand, string> = { unknown: "text-muted-foreground", risky: "text-critical", needs_work: "text-high", ready: "text-success" };

type Props = {
  /** null = not checked yet: the card says so and shows no number and no bar (never a 0). */
  score: number | null;
  /** Old way (the Report screen): "3 open issues · demo data" is made from this. */
  openCount?: number;
  /** The number to count up FROM (the previous audit's score). Leave out to start at 0. */
  startFrom?: number | null;
  band?: ScoreBand;
  bandLabel?: string;
  /** "▲ +23 since last audit" */
  deltaText?: string;
  caption?: string;
};

export function ScoreCard({ score, openCount = 0, startFrom, band, bandLabel, deltaText, caption }: Props) {
  const reduced = useReducedMotion();
  // progress is the live number (0 to 100) that the bar and the count-up both follow.
  // With "reduce motion" on, it starts at the final score, so nothing counts up.
  const initial = reduced ? (score ?? 0) : (startFrom ?? 0);
  const progress = useSharedValue(initial);
  const [displayed, setDisplayed] = useState(initial);

  useEffect(() => {
    if (score === null) return;
    if (reduced) {
      progress.set(score);
      setDisplayed(score);
      return;
    }
    progress.set(withSpring(score, { damping: 18, stiffness: 120 }));
  }, [score, reduced, progress]);

  // Runs on the UI thread. A worklet can't call setState, so it hands the new integer to the JS thread.
  // The spring can overshoot a little, so the shown number stays between 0 and 100.
  useAnimatedReaction(
    () => Math.round(Math.min(100, Math.max(0, progress.get()))),
    (value, previous) => {
      if (value !== previous) scheduleOnRN(setDisplayed, value);
    },
  );

  const fillStyle = useAnimatedStyle(() => ({
    width: `${Math.min(100, Math.max(0, progress.get()))}%`,
  }));

  const spoken =
    score === null ? "Production score: not checked yet." : `Production score ${score} out of 100${bandLabel ? `, ${bandLabel.toLowerCase()}` : ""}${deltaText ? `, ${deltaText.replace(/^[▲▼]\s*/, "")}` : ""}.`;

  return (
    <View
      accessible
      // The final score, so a screen reader doesn't read every number of the count-up.
      accessibilityLabel={spoken}
      accessibilityLiveRegion="polite"
      className="gap-2 rounded-xl border border-border bg-card p-4"
    >
      <View className="flex-row items-baseline justify-between gap-2">
        <Text className="text-sm text-muted-foreground">Production score</Text>
        {band && bandLabel ? <Text className={`text-sm font-semibold ${BAND_TEXT[band]}`}>{bandLabel}</Text> : null}
      </View>
      {score === null ? (
        <Text className="text-2xl font-bold text-card-foreground">Not checked yet</Text>
      ) : (
        <>
          <View className="flex-row items-baseline gap-1">
            <Text className="text-5xl font-bold text-card-foreground">{displayed}</Text>
            <Text className="text-lg text-muted-foreground">/100</Text>
          </View>
          <View className="h-3 overflow-hidden rounded-full bg-muted">
            <AnimatedView className={`h-full rounded-full ${band ? BAND_BAR[band] : barColor(score)}`} style={fillStyle} />
          </View>
        </>
      )}
      {deltaText ? <Text className="text-sm text-muted-foreground">{deltaText}</Text> : null}
      <Text className="text-xs text-muted-foreground">{caption ?? `${openIssuesText(openCount)} · demo data`}</Text>
    </View>
  );
}
