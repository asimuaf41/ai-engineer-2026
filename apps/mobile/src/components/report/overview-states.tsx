// Everything the Overview shows when it is NOT simply the report: the first-load skeleton, offline, busy, and "update the app".
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { AnimatedView } from "@/components/animated";

// The score card's shape in grey blocks, while the very first report loads. A calm pulse, not a spinner (and no pulse with Reduce Motion).
export function OverviewSkeleton() {
  const reduced = useReducedMotion();
  const opacity = useSharedValue(1);
  useEffect(() => {
    if (reduced) {
      opacity.set(0.7);
      return;
    }
    opacity.set(withRepeat(withTiming(0.4, { duration: 900 }), -1, true));
    return () => cancelAnimation(opacity);
  }, [reduced, opacity]);
  const pulse = useAnimatedStyle(() => ({ opacity: opacity.get() }));

  return (
    <AnimatedView accessible accessibilityLabel="Loading your report" accessibilityRole="progressbar" style={pulse} className="gap-3 rounded-xl border border-border bg-card p-4">
      <View className="h-4 w-32 rounded bg-muted" />
      <View className="h-12 w-28 rounded bg-muted" />
      <View className="h-3 rounded-full bg-muted" />
      <View className="h-3 w-48 rounded bg-muted" />
    </AnimatedView>
  );
}

// A calm amber bar (word AND colour). Used for "Offline. Showing your last report." and "Busy, try again in N s".
// `live` = a screen reader announces it when it appears. The busy countdown changes every second, so it must NOT be live (it would talk
// over the person 30 times); the bar is still there to read.
export function NoticeBar({ text, live = true }: { text: string; live?: boolean }) {
  return (
    <View {...(live ? { accessibilityLiveRegion: "polite" as const, accessibilityRole: "alert" as const } : {})} className="rounded-xl border border-medium/40 bg-medium/15 px-4 py-3">
      <Text className="text-sm font-semibold text-foreground">{text}</Text>
    </View>
  );
}

// Whole seconds until `until` (a Date.now() time). Re-draws once a second; the number is worked out from the clock at that moment,
// so the very first frame is already right even if the screen has been open for a long time.
export function useSecondsLeft(until: number | null): number {
  const [, tick] = useState(0);
  useEffect(() => {
    if (until === null) return;
    const id = setInterval(() => tick((value) => value + 1), 1000);
    return () => clearInterval(id);
  }, [until]);
  return until === null ? 0 : Math.max(0, Math.ceil((until - Date.now()) / 1000));
}

export function busyText(secondsLeft: number): string {
  return secondsLeft > 0 ? `Busy, try again in ${secondsLeft} s` : "Ready again. Pull down to refresh.";
}

function RetryButton({ onPress, disabled = false }: { onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Retry"
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      className={`min-h-12 items-center justify-center rounded-xl bg-primary px-6 ${disabled ? "opacity-50" : "active:opacity-70"}`}
    >
      <Text className="text-base font-semibold text-primary-foreground">Retry</Text>
    </Pressable>
  );
}

// First load failed and there is nothing to show yet.
export function OfflineCard({ onRetry }: { onRetry: () => void }) {
  return (
    <View className="items-center gap-3 rounded-xl border border-border bg-card p-6">
      <Text accessibilityRole="header" className="text-lg font-semibold text-card-foreground">
        You&apos;re offline
      </Text>
      <Text className="text-center text-muted-foreground">Check your connection, then try again.</Text>
      <RetryButton onPress={onRetry} />
    </View>
  );
}

// Too many requests and nothing to show yet.
export function BusyCard({ until, onRetry }: { until: number | null; onRetry: () => void }) {
  const left = useSecondsLeft(until);
  return (
    <View className="items-center gap-3 rounded-xl border border-border bg-card p-6">
      <Text accessibilityRole="header" className="text-lg font-semibold text-card-foreground">
        {busyText(left)}
      </Text>
      <RetryButton onPress={onRetry} disabled={left > 0} />
    </View>
  );
}

// The server answered in a shape this version of the app doesn't understand. Full screen, no crash, nothing else to do.
export function UpdateAppScreen() {
  return (
    <View className="flex-1 items-center justify-center gap-3 p-8">
      <Text accessibilityRole="header" className="text-center text-2xl font-bold text-foreground">
        Please update Shipwright
      </Text>
      <Text className="text-center text-base text-muted-foreground">This version of the app can&apos;t read the newest report. Update it from the store to see your score again.</Text>
    </View>
  );
}
