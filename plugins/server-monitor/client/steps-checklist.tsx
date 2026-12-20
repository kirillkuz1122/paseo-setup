import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { z } from "zod";

export const StepItemSchema = z.object({
  title: z.string(),
  status: z.enum(["pending", "in_progress", "done", "skipped", "failed"]).catch("pending"),
});

export const StepsChecklistDataSchema = z.object({
  steps: z.array(StepItemSchema),
  callId: z.string().optional(),
});

export type StepsChecklistData = z.infer<typeof StepsChecklistDataSchema>;

function stepAppearance(
  status: z.infer<typeof StepItemSchema>["status"],
  colors: PluginTimelineItemProps["theme"]["colors"],
): { icon: string; color: string; textColor: string; weight: "400" | "600" } {
  switch (status) {
    case "done":
      return {
        icon: "CircleCheck",
        color: colors.statusSuccess,
        textColor: colors.foregroundMuted,
        weight: "400",
      };
    case "in_progress":
      return {
        icon: "CirclePlay",
        color: colors.accent,
        textColor: colors.foreground,
        weight: "600",
      };
    case "failed":
      return {
        icon: "CircleX",
        color: colors.statusDanger,
        textColor: colors.statusDanger,
        weight: "600",
      };
    case "skipped":
      return {
        icon: "CircleMinus",
        color: colors.foregroundMuted,
        textColor: colors.foregroundMuted,
        weight: "400",
      };
    case "pending":
    default:
      return {
        icon: "Circle",
        color: colors.foregroundMuted,
        textColor: colors.foregroundMuted,
        weight: "400",
      };
  }
}

export function StepsChecklistCard({
  item,
  theme,
}: PluginTimelineItemProps<StepsChecklistData>) {
  const { steps } = item.data;
  const total = steps.length;
  const doneCount = steps.filter((s) => s.status === "done" || s.status === "skipped").length;
  const hasFailed = steps.some((s) => s.status === "failed");
  const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;

  const progressColor = hasFailed
    ? theme.colors.statusDanger
    : doneCount === total && total > 0
      ? theme.colors.statusSuccess
      : theme.colors.accent;

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 12,
        padding: 12,
        gap: 8,
        marginVertical: 4,
      }}
    >
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon name="ListChecks" size={15} color={progressColor} />
          <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>
            План выполнения
          </Text>
        </View>
        <Text style={{ color: progressColor, fontSize: 12, fontWeight: "700" }}>
          {doneCount} / {total} ({pct}%)
        </Text>
      </View>

      <View
        style={{
          height: 5,
          borderRadius: 999,
          backgroundColor: theme.colors.surface2,
          overflow: "hidden",
        }}
      >
        <View
          style={{
            height: "100%",
            width: `${pct}%`,
            borderRadius: 999,
            backgroundColor: progressColor,
          }}
        />
      </View>

      <View style={{ gap: 6, paddingTop: 2 }}>
        {steps.map((step, idx) => {
          const style = stepAppearance(step.status, theme.colors);
          return (
            <View
              key={`${idx}-${step.title}`}
              style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
            >
              <Icon name={style.icon} size={14} color={style.color} />
              <Text
                style={{
                  flex: 1,
                  color: style.textColor,
                  fontSize: 13,
                  fontWeight: style.weight,
                }}
              >
                {step.title}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}
