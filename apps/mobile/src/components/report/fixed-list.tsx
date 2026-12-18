import type { ReportV1 } from "@repo/ai/shared";
import { Text, View } from "react-native";

const MAX_ROWS = 5; // the rest are on the web report

// "Fixed by Shipwright": what was wrong, and what is true now. Only with live proof (both sentences exist); otherwise we say plainly
// "Fixed in code" and never make up a before and after.
export function FixedList({ fixed }: { fixed: ReportV1["fixed"] }) {
  if (fixed.length === 0) return null;
  const shown = fixed.slice(0, MAX_ROWS);
  return (
    <View className="gap-3">
      <Text accessibilityRole="header" className="text-lg font-semibold text-foreground">
        Fixed by Shipwright
      </Text>
      {shown.map((fix) => {
        const live = Boolean(fix.before?.summary && fix.after?.summary && fix.after.result === "not_reproduced");
        return (
          <View key={fix.id} className="gap-2 rounded-xl border border-border bg-card p-4">
            <View className="flex-row items-start justify-between gap-3">
              <Text className="flex-1 text-base font-semibold text-card-foreground">{`✓ ${fix.title}`}</Text>
              <Text className="text-sm font-semibold text-success">{`+${fix.points}`}</Text>
            </View>
            {live ? (
              <>
                <Text className="text-sm text-critical">{`Before: ${fix.before?.summary ?? ""}`}</Text>
                <Text className="text-sm text-success">{`After: ${fix.after?.summary ?? ""}`}</Text>
              </>
            ) : (
              <Text className="text-sm text-muted-foreground">Fixed in code.</Text>
            )}
          </View>
        );
      })}
      {fixed.length > MAX_ROWS ? <Text className="text-sm text-muted-foreground">{`+${fixed.length - MAX_ROWS} more on the web report`}</Text> : null}
    </View>
  );
}
