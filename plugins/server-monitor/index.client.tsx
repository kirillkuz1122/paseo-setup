import type {
  PluginButtonRegistration,
  PluginClientContext,
  PluginPaseoApi,
  PluginSidebarItemProps,
  TerminalRef,
  WorkspaceRef,
} from "@getpaseo/plugin/client";
import { usePaseo, useSubscription, useTerminals, useWorkspaces } from "@getpaseo/plugin/client";
import { SidebarRow, useToast, type ToastApi } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text } from "react-native";
import { openAntigravityUsage } from "./client/antigravity-usage";
import { ServerMonitorScreen } from "./client/monitor";
import { launchSecurityCheckAgent } from "./client/security-agent";
import {
  StepItemSchema,
  StepsChecklistCard,
  StepsChecklistDataSchema,
} from "./client/steps-checklist";
import { streamSecurityAlerts, type SecuritySnapshot } from "./shared/security";
import { streamServerStats, type ServerStats } from "./shared/stats";

const runtimeByHost = new Map<
  string,
  {
    paseo: PluginPaseoApi;
    toast: ToastApi | null;
    getWorkspaces: () => readonly WorkspaceRef[];
    getTerminals: () => readonly TerminalRef[];
  }
>();

function useHostRuntimeRegistration(hostId: string) {
  const paseo = usePaseo();
  const toast = useToast();
  const workspaces = useWorkspaces();
  const terminals = useTerminals();
  const workspacesRef = useRef(workspaces);
  const terminalsRef = useRef(terminals);

  useEffect(() => {
    workspacesRef.current = workspaces;
  }, [workspaces]);

  useEffect(() => {
    terminalsRef.current = terminals;
  }, [terminals]);

  useEffect(() => {
    runtimeByHost.set(hostId, {
      paseo,
      toast,
      getWorkspaces: () => workspacesRef.current,
      getTerminals: () => terminalsRef.current,
    });
  }, [hostId, paseo, toast]);

  return { paseo, toast, workspacesRef, terminalsRef };
}

function ServerMonitorSidebarItem({ currentScreen, openScreen, theme, host }: PluginSidebarItemProps) {
  const [stats, setStats] = useState<ServerStats | null>(null);
  const [security, setSecurity] = useState<SecuritySnapshot | null>(null);
  const { toast } = useHostRuntimeRegistration(host.id);
  const lastAlertIdRef = useRef<string | null>(null);

  const subInput = useMemo(() => ({ intervalMs: 4000 }), []);
  const emptySecurityInput = useMemo(() => ({}), []);
  const onEvent = useCallback((nextStats: ServerStats) => {
    setStats(nextStats);
  }, []);

  const onSecurityEvent = useCallback(
    (nextSecurity: SecuritySnapshot) => {
      setSecurity(nextSecurity);
      const latest = nextSecurity.alerts[0];
      if (!latest) return;
      if (lastAlertIdRef.current === null) {
        lastAlertIdRef.current = latest.id;
        return;
      }
      if (lastAlertIdRef.current !== latest.id) {
        lastAlertIdRef.current = latest.id;
        toast.show(
          `🚨 ${latest.title}${latest.ip ? ` (${latest.ip})` : ""}`,
          {
            variant:
              latest.severity === "critical" || latest.severity === "high"
                ? "error"
                : latest.severity === "warning"
                  ? "warning"
                  : "info",
            durationMs: 6000,
          },
        );
      }
    },
    [toast],
  );

  useSubscription(streamServerStats, subInput, onEvent);
  useSubscription(streamSecurityAlerts, emptySecurityInput, onSecurityEvent);

  const alertCount = security?.unacknowledgedCount ?? 0;
  const cpuSummary = stats
    ? `${Math.round(stats.cpuUsedPct)}% · ${stats.ramUsedGb.toFixed(1)}G`
    : undefined;
  const summary =
    alertCount > 0
      ? `⚠ ${alertCount}${cpuSummary ? ` · ${cpuSummary}` : ""}`
      : cpuSummary;

  return (
    <SidebarRow
      icon={alertCount > 0 ? "ShieldAlert" : "Activity"}
      label="Server Monitor"
      active={currentScreen?.screenId === "server-monitor"}
      trailing={
        summary ? (
          <Text
            style={{
              color: alertCount > 0 ? theme.colors.statusDanger : theme.colors.foregroundMuted,
              fontSize: 11,
              fontWeight: alertCount > 0 ? "700" : "400",
            }}
          >
            {summary}
          </Text>
        ) : undefined
      }
      onPress={() => openScreen({ screenId: "server-monitor" })}
    />
  );
}

function AntigravityUsageSidebarItem({ host }: PluginSidebarItemProps) {
  const [busy, setBusy] = useState(false);
  const { paseo, toast, workspacesRef, terminalsRef } = useHostRuntimeRegistration(host.id);

  const handlePress = useCallback(() => {
    if (busy) return;
    setBusy(true);
    void openAntigravityUsage({
      paseo,
      hostId: host.id,
      getWorkspaces: () => workspacesRef.current,
      getTerminals: () => terminalsRef.current,
      toast,
    })
      .catch((error) => {
        toast.error(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        setBusy(false);
      });
  }, [busy, paseo, host.id, workspacesRef, terminalsRef, toast]);

  return (
    <SidebarRow
      icon="Gauge"
      label={busy ? "Antigravity (/usage)..." : "Antigravity /usage"}
      onPress={handlePress}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  let disposed = false;
  const headerButtons = new Map<string, PluginButtonRegistration<string>>();

  const ensureHeaderButton = (workspaceId: string) => {
    if (disposed || headerButtons.has(workspaceId)) return;
    const reg = client.addHeaderButton({
      id: "antigravity-usage",
      workspaceId,
      button: {
        title: "Antigravity /usage",
        icon: "Gauge",
        behavior: {
          kind: "action",
          onPress: async () => {
            const entry = Array.from(runtimeByHost.values())[0];
            await openAntigravityUsage({
              paseo: entry?.paseo ?? client.paseo,
              workspaceId,
              getWorkspaces: entry?.getWorkspaces,
              getTerminals: entry?.getTerminals,
              toast: entry?.toast ?? null,
            });
          },
        },
      },
    });
    headerButtons.set(workspaceId, reg);
  };

  const removeHeaderButton = (workspaceId: string) => {
    const reg = headerButtons.get(workspaceId);
    if (!reg) return;
    reg.remove();
    headerButtons.delete(workspaceId);
  };

  const syncWorkspaces = async () => {
    try {
      const result = await client.paseo.workspaces.list();
      for (const ws of result.entries) {
        if (!ws.archivingAt && !ws.background) {
          ensureHeaderButton(ws.id);
        }
      }
    } catch {
      // Ignore if host API is not connected yet; workspace updates will populate buttons.
    }
  };

  void syncWorkspaces();
  const retryTimer = setTimeout(() => {
    if (!disposed && headerButtons.size === 0) {
      void syncWorkspaces();
    }
  }, 1500);

  const unsubscribeWorkspaces = client.paseo.workspaces.subscribe((update) => {
    if (update.kind === "remove") {
      removeHeaderButton(update.id);
      return;
    }
    if (update.workspace.archivingAt || update.workspace.background) {
      removeHeaderButton(update.workspace.id);
    } else {
      ensureHeaderButton(update.workspace.id);
    }
  });

  client.addScreen({
    id: "server-monitor",
    title: "Server Monitor",
    Component: ServerMonitorScreen,
  });

  client.addSidebarFooterItem({
    id: "server-monitor",
    title: "Server Monitor",
    Component: ServerMonitorSidebarItem,
  });

  client.addSidebarFooterItem({
    id: "antigravity-usage",
    title: "Antigravity /usage",
    Component: AntigravityUsageSidebarItem,
  });

  client.addCommandCenterItem({
    id: "open-server-monitor",
    title: "Open Server Monitor & Security",
    icon: "ShieldAlert",
    keywords: ["server", "monitor", "security", "alerts", "ip", "block", "cpu", "ram"],
    context: "global",
    onSelect: ({ openScreen }) => {
      openScreen({ screenId: "server-monitor" });
    },
  });

  client.addCommandCenterItem({
    id: "run-security-check-agent",
    title: "Security: Launch Quick Check Agent",
    icon: "Bot",
    keywords: ["security", "attack", "ip", "check", "audit", "qubite"],
    context: "global",
    onSelect: async ({ paseo }) => {
      const firstEntry = Array.from(runtimeByHost.entries())[0];
      const hostId = firstEntry?.[0] ?? "";
      await launchSecurityCheckAgent({
        paseo: firstEntry?.[1]?.paseo ?? paseo,
        hostId,
        getWorkspaces: firstEntry?.[1]?.getWorkspaces,
        toast: firstEntry?.[1]?.toast ?? null,
        snapshot: null,
      });
    },
  });

  client.addCommandCenterItem({
    id: "open-antigravity-usage",
    title: "Antigravity: Open /usage",
    icon: "Gauge",
    keywords: ["antigravity", "agy", "usage", "quota", "limits"],
    context: "workspace",
    onSelect: async ({ workspace, paseo }) => {
      const entry = Array.from(runtimeByHost.values())[0];
      await openAntigravityUsage({
        paseo: entry?.paseo ?? paseo,
        workspaceId: workspace.id,
        getWorkspaces: entry?.getWorkspaces,
        getTerminals: entry?.getTerminals,
        toast: entry?.toast ?? null,
      });
    },
  });

  client.addTimelineRenderer({
    kind: "steps-checklist",
    version: 1,
    schema: StepsChecklistDataSchema,
    Component: StepsChecklistCard,
  });

  client.addTimelineTransformer({
    id: "antigravity-steps-checklist",
    query: { itemType: "tool_call" },
    transform: ({ item }) => {
      if (item.name !== "update_steps" || item.detail.type !== "unknown") {
        return undefined;
      }
      const input = item.detail.input;
      if (typeof input !== "object" || input === null || !("steps" in input)) {
        return undefined;
      }
      const rawSteps = (input as { steps?: unknown }).steps;
      if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
        return undefined;
      }
      const parsedSteps = rawSteps
        .map((entry) => StepItemSchema.safeParse(entry))
        .filter((res) => res.success)
        .map((res) => res.data);
      if (parsedSteps.length === 0) {
        return undefined;
      }
      return {
        items: [
          {
            type: "plugin",
            id: `steps-${item.callId}`,
            kind: "steps-checklist",
            version: 1,
            data: { steps: parsedSteps, callId: item.callId },
          },
        ],
      };
    },
  });

  return () => {
    disposed = true;
    clearTimeout(retryTimer);
    unsubscribeWorkspaces();
    for (const reg of headerButtons.values()) {
      reg.remove();
    }
    headerButtons.clear();
  };
}
