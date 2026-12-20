import type {
  PluginButtonRegistration,
  PluginClientContext,
  PluginSidebarItemProps,
  PluginWorkspaceRowBadgeItemProps,
} from "@getpaseo/plugin/client";
import { useSubscription } from "@getpaseo/plugin/client";
import { SidebarRow, WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { snapshotSub, type WorkspaceSummary } from "./shared/contracts";
import { AllClientsScreen, TimerPanel } from "./client/panel";
import { fmtShort, liveMs, publish, summaryOf, useTimerSnapshot } from "./client/store";
import { ActivityWatcher } from "./client/watcher";

const EMPTY = {};

/** Footer row: today's total. Also hosts the single snapshot subscription and the activity watcher. */
function FooterItem({ openScreen, currentScreen }: PluginSidebarItemProps) {
  const onEvent = useCallback((e: { workspaces: WorkspaceSummary[]; now: number }) => publish(e.workspaces, e.now), []);
  useSubscription(snapshotSub, EMPTY, onEvent);
  const snap = useTimerSnapshot();
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  const ws = snap?.workspaces ?? [];
  const today = ws.reduce((s, w) => s + liveMs(snap, w.todayMs, w.running), 0);
  const running = ws.some((w) => w.running);
  return (
    <>
      <ActivityWatcher />
      <SidebarRow
        icon="Timer"
        label={`${running ? "● " : ""}Время сегодня: ${fmtShort(today)}`}
        active={currentScreen !== null}
        onPress={() => openScreen({ screenId: "work-timer" })}
      />
    </>
  );
}

function Badge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const snap = useTimerSnapshot();
  const sum = summaryOf(snap, workspaceId);
  if (!sum || (sum.todayMs < 60_000 && !sum.running)) return null;
  return (
    <WorkspaceRowBadge
      icon="Timer"
      tone={sum.running ? "success" : "muted"}
      label={fmtShort(liveMs(snap, sum.todayMs, sum.running))}
      accessibilityLabel={`Сегодня ${fmtShort(sum.todayMs)}`}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];
  const buttons = new Map<string, PluginButtonRegistration<string>>();

  cleanups.push(client.addWorkspacePanel({ id: "work-timer", title: "Время", icon: "Timer", Component: TimerPanel }));
  cleanups.push(client.addScreen({ id: "work-timer", title: "Учёт времени", Component: AllClientsScreen }));
  cleanups.push(client.addSidebarFooterItem({ id: "work-timer", title: "Учёт времени", Component: FooterItem }));
  cleanups.push(client.addWorkspaceRowBadgeItem({ id: "work-timer", title: "Время", icon: "Timer", Component: Badge }));

  const ensureButton = (workspaceId: string) => {
    if (buttons.has(workspaceId)) return;
    buttons.set(workspaceId, client.addHeaderButton({
      id: "work-timer",
      workspaceId,
      button: {
        title: "Время и клиент",
        icon: "Timer",
        behavior: { kind: "action", onPress: () => client.openPanel("work-timer", { workspaceId }) },
      },
    }));
  };
  const dropButton = (workspaceId: string) => {
    buttons.get(workspaceId)?.remove();
    buttons.delete(workspaceId);
  };

  void client.paseo.workspaces.list().then((r) => {
    for (const ws of r.entries) if (!ws.archivingAt && !ws.background) ensureButton(ws.id);
  }).catch(() => undefined);
  const unsubscribe = client.paseo.workspaces.subscribe((u) => {
    if (u.kind === "remove") return dropButton(u.id);
    if (u.workspace.archivingAt || u.workspace.background) dropButton(u.workspace.id);
    else ensureButton(u.workspace.id);
  });

  return () => {
    unsubscribe();
    for (const id of [...buttons.keys()]) dropButton(id);
    for (const c of cleanups) c();
  };
}
