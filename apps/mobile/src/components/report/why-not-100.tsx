import type { WhyNot100 } from "@repo/ai/shared";
import { Text, View } from "react-native";

// "Why not 100?": the biggest open problems and the points each one costs, in the same words as the website.
export function WhyNot100List({ why }: { why: WhyNot100 }) {
  return (
    <View className="gap-2 rounded-xl border border-border bg-card p-4">
      <Text accessibilityRole="header" className="text-sm font-semibold text-muted-foreground">
        Why not 100?
      </Text>
      {why.rows.map((row) => (
        <View key={row.id} accessible accessibilityLabel={`minus ${row.points} points: ${row.title}`} className="flex-row items-baseline gap-3">
          <Text className="w-10 text-base font-semibold text-card-foreground">{`−${row.points}`}</Text>
          <Text className="flex-1 text-base text-card-foreground">{row.title}</Text>
        </View>
      ))}
      {why.moreCount > 0 ? <Text className="text-sm text-muted-foreground">{`+${why.moreCount} more (−${why.morePoints} points)`}</Text> : null}
      {why.otherPoints > 0 ? <Text className="text-sm text-muted-foreground">{`Other problems not listed here: −${why.otherPoints} points`}</Text> : null}
    </View>
  );
}
