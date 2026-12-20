import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import { formatClockTime, formatCountdown } from "./format";
import { limitStore, useAgentLimitState, useLiveClock } from "./store";

export const LIMIT_ERROR_CARD_KIND = "limit-error-card";

export const LimitErrorCardDataSchema = z.object({
  message: z.string(),
});

export type LimitErrorCardData = z.infer<typeof LimitErrorCardDataSchema>;

function ActionButton({
  label,
  icon,
  primary,
  disabled,
  theme,
  onPress,
}: {
  label: string;
  icon: string;
  primary?: boolean;
  disabled?: boolean;
  theme: PluginTimelineItemProps["theme"];
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: primary ? theme.colors.accent : theme.colors.border,
        backgroundColor: primary ? theme.colors.accent : theme.colors.surface2,
        opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
      })}
    >
      <Icon
        name={icon}
        size={14}
        color={primary ? theme.colors.accentForeground : theme.colors.foreground}
      />
      <Text
        style={{
          color: primary ? theme.colors.accentForeground : theme.colors.foreground,
          fontSize: 13,
          fontWeight: "600",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function LimitErrorCard({
  agentId,
  item,
  theme,
  layout,
}: PluginTimelineItemProps<LimitErrorCardData>) {
  const state = useAgentLimitState(agentId);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const isActiveForThisError =
    state !== null &&
    (state.errorMessage.trim() === item.data.message.trim() ||
      item.data.message.includes(state.errorMessage.trim()) ||
      state.errorMessage.includes(item.data.message.trim()));

  const isWaiting = isActiveForThisError && state?.phase === "waiting_for_reset";
  const nowMs = useLiveClock(isWaiting, state?.nextAttemptAt ?? null);

  const runAction = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setLocalError(null);
    try {
      await work();
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const resetClock = isActiveForThisError
    ? formatClockTime(state.nextAttemptAt ?? state.resetsAt)
    : null;
  const countdown = isWaiting ? formatCountdown(state.nextAttemptAt, nowMs) : null;

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: isActiveForThisError
          ? theme.colors.statusWarning
          : theme.colors.border,
        borderWidth: 1,
        borderRadius: 12,
        padding: layout.compact ? 10 : 12,
        gap: 8,
        marginVertical: 4,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ paddingTop: 2 }}>
          <Icon name="AlertTriangle" size={16} color={theme.colors.statusDanger} />
        </View>
        <Text
          selectable
          style={{
            flex: 1,
            color: theme.colors.foreground,
            fontSize: 13,
            lineHeight: 19,
          }}
        >
          {item.data.message}
        </Text>
      </View>

      {isActiveForThisError && state.phase === "limit_hit" ? (
        <View style={{ gap: 8, paddingTop: 2 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <ActionButton
              label={
                resetClock
                  ? `Автопродолжить до завершения (~${resetClock})`
                  : "Автопродолжить до завершения"
              }
              icon="Play"
              primary
              disabled={busy}
              theme={theme}
              onPress={() =>
                void runAction(async () => {
                  await limitStore.arm(agentId);
                })
              }
            />
            <ActionButton
              label="Скрыть"
              icon="X"
              disabled={busy}
              theme={theme}
              onPress={() =>
                void runAction(async () => {
                  await limitStore.cancel(agentId, true);
                })
              }
            />
          </View>
          {state.lastActionError ? (
            <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
              {state.lastActionError}
            </Text>
          ) : null}
        </View>
      ) : null}

      {isActiveForThisError && state.phase === "waiting_for_reset" ? (
        <View style={{ gap: 8, paddingTop: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="Clock" size={14} color={theme.colors.statusWarning} />
            <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
              {resetClock
                ? `Автопродолжение в ${resetClock} (через ${countdown})`
                : `Автопродолжение через ${countdown}`}
              {state.attemptCount > 0 ? ` · попытка ${state.attemptCount + 1}/${state.maxAttempts}` : ""}
            </Text>
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <ActionButton
              label="Продолжить сейчас"
              icon="Play"
              disabled={busy}
              theme={theme}
              onPress={() =>
                void runAction(async () => {
                  const res = await limitStore.continueNow(agentId, true);
                  if (!res.ok && res.message) setLocalError(res.message);
                })
              }
            />
            <ActionButton
              label="Отменить"
              icon="X"
              disabled={busy}
              theme={theme}
              onPress={() =>
                void runAction(async () => {
                  await limitStore.cancel(agentId, false);
                })
              }
            />
          </View>
        </View>
      ) : null}

      {isActiveForThisError &&
      (state.phase === "sending_auto" || state.phase === "running_auto") ? (
        <View style={{ gap: 8, paddingTop: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="RefreshCw" size={14} color={theme.colors.accent} />
            <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
              {`Автопродолжение запущено (шаг ${state.attemptCount}) — если лимит повторится, продолжу снова`}
            </Text>
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <ActionButton
              label="Остановить автоповтор"
              icon="Square"
              disabled={busy}
              theme={theme}
              onPress={() =>
                void runAction(async () => {
                  await limitStore.cancel(agentId, false);
                })
              }
            />
          </View>
        </View>
      ) : null}

      {localError ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{localError}</Text>
      ) : null}
    </View>
  );
}
