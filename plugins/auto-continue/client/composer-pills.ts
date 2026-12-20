import type {
  PluginButton,
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import type { AgentLimitState } from "../shared/contracts";
import { formatClockTime, formatCountdown } from "./format";
import { limitStore } from "./store";

function buildPillButton(
  state: AgentLimitState,
  nowMs: number,
  actions: Pick<typeof limitStore, "arm" | "cancel" | "continueNow">,
): PluginButton<string> {
  if (state.phase === "limit_hit") {
    const resetsMs = state.resetsAt ? Date.parse(state.resetsAt) : Number.NaN;
    const futureReset = Number.isFinite(resetsMs) && resetsMs > nowMs + 10_000;
    const resetLabel = futureReset ? formatClockTime(state.resetsAt) : null;
    return {
      title: "Автоматически продолжать после сброса лимита до завершения",
      label: resetLabel ? `Автопродолжить (${resetLabel})` : "Автопродолжить",
      icon: "Play",
      behavior: {
        kind: "action",
        onPress: async () => {
          await actions.arm(state.agentId);
        },
      },
    };
  }

  if (state.phase === "waiting_for_reset") {
    const countdown = formatCountdown(state.nextAttemptAt, nowMs);
    const targetClock = formatClockTime(state.nextAttemptAt);
    return {
      title: targetClock
        ? `Автопродолжение запланировано на ${targetClock}`
        : "Ожидание сброса лимита",
      label: `Жду ${countdown} · Авто`,
      icon: "Clock",
      behavior: {
        kind: "menu",
        items: [
          {
            kind: "item",
            id: "continue-now",
            title: "Продолжить сейчас",
            icon: "Play",
            behavior: {
              kind: "action",
              onPress: async () => {
                await actions.continueNow(state.agentId, true);
              },
            },
          },
          {
            kind: "item",
            id: "cancel-auto",
            title: "Отменить автопродолжение",
            icon: "X",
            behavior: {
              kind: "action",
              onPress: async () => {
                await actions.cancel(state.agentId, false);
              },
            },
          },
          {
            kind: "separator",
            id: "sep-hide",
          },
          {
            kind: "item",
            id: "dismiss-pill",
            title: "Скрыть кнопку",
            icon: "EyeOff",
            behavior: {
              kind: "action",
              onPress: async () => {
                await actions.cancel(state.agentId, true);
              },
            },
          },
        ],
      },
    };
  }

  return {
    title: "Автопродолжение выполняется до завершения",
    label:
      state.attemptCount > 1
        ? `Автопродолжение… (#${state.attemptCount})`
        : "Автопродолжение…",
    icon: "RefreshCw",
    behavior: {
      kind: "menu",
      items: [
        {
          kind: "item",
          id: "stop-auto",
          title: "Остановить автоповтор",
          icon: "Square",
          behavior: {
            kind: "action",
            onPress: async () => {
              await actions.cancel(state.agentId, false);
            },
          },
        },
      ],
    },
  };
}

export function attachComposerPills(client: PluginClientContext): () => void {
  const pills = new Map<
    string,
    { workspaceId: string; registration: PluginButtonRegistration<string> }
  >();
  let disposed = false;
  let tickTimer: ReturnType<typeof setInterval> | null = null;

  const stopTicker = () => {
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  };

  const sync = () => {
    if (disposed) return;
    const states = limitStore.getStates();
    const nowMs = Date.now();
    const activeIds = new Set<string>();
    let hasWaiting = false;

    for (const state of states) {
      if (state.phase === "waiting_for_reset") hasWaiting = true;
      if (!state.workspaceId) continue;
      activeIds.add(state.agentId);

      const button = buildPillButton(state, nowMs, limitStore);
      const existing = pills.get(state.agentId);
      if (existing && existing.workspaceId === state.workspaceId) {
        existing.registration.update(button);
        continue;
      }
      if (existing) {
        existing.registration.remove();
        pills.delete(state.agentId);
      }

      const registration = client.addComposerPill({
        id: "auto-continue-limit",
        workspaceId: state.workspaceId,
        agentId: state.agentId,
        button,
      });
      pills.set(state.agentId, {
        workspaceId: state.workspaceId,
        registration,
      });
    }

    for (const [agentId, entry] of pills.entries()) {
      if (!activeIds.has(agentId)) {
        entry.registration.remove();
        pills.delete(agentId);
      }
    }

    if (hasWaiting && tickTimer === null) {
      tickTimer = setInterval(sync, 10_000);
    } else if (!hasWaiting) {
      stopTicker();
    }
  };

  const unsub = limitStore.subscribe(sync);
  sync();

  return () => {
    disposed = true;
    stopTicker();
    unsub();
    for (const entry of pills.values()) {
      entry.registration.remove();
    }
    pills.clear();
  };
}
