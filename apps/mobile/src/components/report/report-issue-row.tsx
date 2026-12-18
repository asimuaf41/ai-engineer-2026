import type { ReportV1 } from "@repo/ai/shared";
import { Link } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { SeverityBadge } from "@/components/severity-badge";
import { AREA_LABEL, SEVERITY_LABEL } from "@/lib/labels";
import { placeLabel } from "@/lib/report-format";

// One open problem from the report. It opens the existing issue screen with the report's id (that screen falls back to the report's
// own row when the id isn't one of the Day 11 demo issues).
export function ReportIssueRow({ item }: { item: ReportV1["open"][number] }) {
  const place = placeLabel(item);
  return (
    <Link href={{ pathname: "/issues/[id]", params: { id: item.id } }} asChild>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${SEVERITY_LABEL[item.severity]} problem, costs ${item.points} points: ${item.title}`}
        accessibilityHint="Opens the details"
        className="min-h-14 gap-2 rounded-xl border border-border bg-card p-4 active:opacity-70"
      >
        <View className="flex-row items-center justify-between gap-2">
          <SeverityBadge severity={item.severity} />
          <Text className="text-xs text-muted-foreground">{`${AREA_LABEL[item.area]} · −${item.points}`}</Text>
        </View>
        <Text className="text-base font-semibold text-card-foreground">{item.title}</Text>
        {place ? (
          <Text numberOfLines={1} className="text-xs text-muted-foreground">
            {place}
          </Text>
        ) : null}
      </Pressable>
    </Link>
  );
}
