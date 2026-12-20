import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { usePaseo, useRpc, useSubscription, useTerminals, useWorkspaces } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  ackSecurityAlertsRpc,
  getSecuritySnapshotRpc,
  runSecurityScanRpc,
  sendTestPushRpc,
  streamSecurityAlerts,
  toggleIpBlockRpc,
  type AlertSeverity,
  type SecuritySnapshot,
  type SuspiciousIpSummary,
} from "../shared/security";
import { getServerStatsRpc, streamServerStats, type ServerStats } from "../shared/stats";
import { openAntigravityUsage } from "./antigravity-usage";
import { launchSecurityCheckAgent } from "./security-agent";

function metricToneColor(pct: number, theme: PluginTheme): string {
  if (pct >= 85) return theme.colors.statusDanger;
  if (pct >= 65) return theme.colors.statusWarning;
  return theme.colors.statusSuccess;
}

function severityColor(severity: AlertSeverity, theme: PluginTheme): string {
  if (severity === "critical" || severity === "high") return theme.colors.statusDanger;
  if (severity === "warning") return theme.colors.statusWarning;
  return theme.colors.statusSuccess;
}

function formatUptime(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

function formatShortTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString([], {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function MetricCard({
  title,
  valueLabel,
  pct,
  subtitle,
  theme,
}: {
  title: string;
  valueLabel: string;
  pct: number;
  subtitle: string;
  theme: PluginTheme;
}) {
  const barColor = metricToneColor(pct, theme);
  const clamped = Math.min(100, Math.max(0, pct));

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 12,
        padding: 14,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "600" }}>{title}</Text>
        <Text style={{ color: barColor, fontSize: 15, fontWeight: "700" }}>{valueLabel}</Text>
      </View>
      <View
        style={{
          height: 8,
          borderRadius: 999,
          backgroundColor: theme.colors.surface2,
          overflow: "hidden",
        }}
      >
        <View
          style={{
            height: "100%",
            width: `${clamped}%`,
            borderRadius: 999,
            backgroundColor: barColor,
          }}
        />
      </View>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{subtitle}</Text>
    </View>
  );
}

export function ServerMonitorScreen({ theme, layout, host, navigation }: PluginScreenProps) {
  const [stats, setStats] = useState<ServerStats | null>(null);
  const [security, setSecurity] = useState<SecuritySnapshot | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [scanningSecurity, setScanningSecurity] = useState(false);
  const [sendingTestPush, setSendingTestPush] = useState(false);
  const [launchingAgent, setLaunchingAgent] = useState(false);
  const [blockingIp, setBlockingIp] = useState<string | null>(null);
  const [openingUsage, setOpeningUsage] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fetchStats = useRpc(getServerStatsRpc);
  const fetchSecurity = useRpc(getSecuritySnapshotRpc);
  const runSecurityScan = useRpc(runSecurityScanRpc);
  const sendTestPush = useRpc(sendTestPushRpc);
  const ackAlerts = useRpc(ackSecurityAlertsRpc);
  const toggleIpBlock = useRpc(toggleIpBlockRpc);

  const paseo = usePaseo();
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
  const toast = useToast();

  const handleEvent = useCallback((nextStats: ServerStats) => {
    setStats(nextStats);
    setErrorMessage(null);
  }, []);

  const handleSecurityEvent = useCallback((nextSecurity: SecuritySnapshot) => {
    setSecurity(nextSecurity);
  }, []);

  const subscriptionInput = useMemo(() => ({ intervalMs: 2500 }), []);
  const emptySecurityInput = useMemo(() => ({}), []);
  const subState = useSubscription(streamServerStats, subscriptionInput, handleEvent);
  useSubscription(streamSecurityAlerts, emptySecurityInput, handleSecurityEvent);

  useEffect(() => {
    void fetchSecurity({})
      .then((snap) => setSecurity(snap))
      .catch(() => {
        // Ignore initial fetch error; subscription will deliver.
      });
  }, [fetchSecurity]);

  const handleRefresh = useCallback(() => {
    if (refreshing) return;
    setRefreshing(true);
    void Promise.all([fetchStats({}), runSecurityScan({ notifyPush: true })])
      .then(([nextStats, nextSecurity]) => {
        setStats(nextStats);
        setSecurity(nextSecurity);
        setErrorMessage(null);
      })
      .catch((error) => {
        setErrorMessage(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        setRefreshing(false);
      });
  }, [fetchStats, runSecurityScan, refreshing]);

  const handleQuickSecurityScan = useCallback(() => {
    if (scanningSecurity) return;
    setScanningSecurity(true);
    void runSecurityScan({ notifyPush: true })
      .then((snap) => {
        setSecurity(snap);
        toast.show(
          `Проверено: ${snap.suspiciousIps24h.length} подозрит. IP за 24ч`,
          { variant: snap.suspiciousIps24h.length > 0 ? "warning" : "success" },
        );
      })
      .catch((error) => {
        toast.error(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        setScanningSecurity(false);
      });
  }, [scanningSecurity, runSecurityScan, toast]);

  const handleSendTestPush = useCallback(() => {
    if (sendingTestPush) return;
    setSendingTestPush(true);
    void sendTestPush({})
      .then((res) => {
        toast.show(res.message, { variant: res.ok ? "success" : "error" });
      })
      .catch((error) => {
        toast.error(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        setSendingTestPush(false);
      });
  }, [sendingTestPush, sendTestPush, toast]);

  const handleAckAll = useCallback(() => {
    void ackAlerts({})
      .then((snap) => setSecurity(snap))
      .catch((error) => toast.error(error instanceof Error ? error.message : String(error)));
  }, [ackAlerts, toast]);

  const handleToggleBlock = useCallback(
    (ip: string, currentlyBlocked: boolean, reason?: string) => {
      if (blockingIp) return;
      setBlockingIp(ip);
      void toggleIpBlock({ ip, block: !currentlyBlocked, reason })
        .then((snap) => {
          setSecurity(snap);
          toast.show(
            !currentlyBlocked ? `IP ${ip} заблокирован в Qubite` : `IP ${ip} разблокирован`,
            { variant: !currentlyBlocked ? "warning" : "info" },
          );
        })
        .catch((error) => {
          toast.error(error instanceof Error ? error.message : String(error));
        })
        .finally(() => {
          setBlockingIp(null);
        });
    },
    [blockingIp, toggleIpBlock, toast],
  );

  const handleLaunchCheckAgent = useCallback(
    (targetIp?: SuspiciousIpSummary) => {
      if (launchingAgent) return;
      setLaunchingAgent(true);
      void launchSecurityCheckAgent({
        paseo,
        hostId: host.id,
        getWorkspaces: () => workspacesRef.current,
        navigation,
        toast,
        snapshot: security,
        targetIp,
      })
        .catch((error) => {
          toast.error(error instanceof Error ? error.message : String(error));
        })
        .finally(() => {
          setLaunchingAgent(false);
        });
    },
    [launchingAgent, paseo, host.id, navigation, toast, security],
  );

  const handleOpenAgyUsage = useCallback(() => {
    if (openingUsage) return;
    setOpeningUsage(true);
    void openAntigravityUsage({
      paseo,
      hostId: host.id,
      getWorkspaces: () => workspacesRef.current,
      getTerminals: () => terminalsRef.current,
      toast,
    })
      .catch((error) => {
        const msg = error instanceof Error ? error.message : String(error);
        setErrorMessage(msg);
        toast.error(msg);
      })
      .finally(() => {
        setOpeningUsage(false);
      });
  }, [openingUsage, paseo, host.id, toast]);

  const padding = layout.compact ? 14 : 22;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding, gap: 12 }}
    >
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 10,
        }}
      >
        <View style={{ gap: 2 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 18, fontWeight: "700" }}>
            {stats ? stats.hostname : "Server Monitor"}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {stats
              ? `Uptime ${formatUptime(stats.uptimeSeconds)} · ${stats.cpuCount} vCPU · ${
                  subState.status === "live" ? "Live" : subState.status
                }`
              : subState.status === "error"
                ? subState.error.message
                : "Connecting to server metrics..."}
          </Text>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open Antigravity /usage"
            onPress={handleOpenAgyUsage}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 8,
              backgroundColor: theme.colors.accent,
            }}
          >
            <Icon name="Gauge" size={14} color={theme.colors.accentForeground} />
            <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>
              {openingUsage ? "Opening..." : "Antigravity /usage"}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Refresh server metrics"
            onPress={handleRefresh}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderRadius: 8,
              backgroundColor: theme.colors.surface2,
              borderColor: theme.colors.border,
              borderWidth: 1,
            }}
          >
            <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>
              {refreshing ? "Updating..." : "Refresh"}
            </Text>
          </Pressable>
        </View>
      </View>

      {errorMessage ? (
        <View
          style={{
            backgroundColor: theme.colors.surface1,
            borderColor: theme.colors.statusDanger,
            borderWidth: 1,
            borderRadius: 10,
            padding: 12,
          }}
        >
          <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>{errorMessage}</Text>
        </View>
      ) : null}

      {/* Security & Intrusion Monitor Section */}
      <View
        style={{
          backgroundColor: theme.colors.surface1,
          borderColor:
            security && security.unacknowledgedCount > 0
              ? theme.colors.statusDanger
              : theme.colors.border,
          borderWidth: 1,
          borderRadius: 12,
          padding: 14,
          gap: 10,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <View style={{ gap: 2, flex: 1, minWidth: 180 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Icon
                name="ShieldAlert"
                size={16}
                color={
                  security && security.suspiciousIps24h.length > 0
                    ? theme.colors.statusDanger
                    : theme.colors.statusSuccess
                }
              />
              <Text style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "700" }}>
                Site Security & Attack Alerts
              </Text>
              {security && security.unacknowledgedCount > 0 ? (
                <View
                  style={{
                    backgroundColor: theme.colors.statusDanger,
                    borderRadius: 999,
                    paddingHorizontal: 7,
                    paddingVertical: 2,
                  }}
                >
                  <Text style={{ color: "#ffffff", fontSize: 11, fontWeight: "700" }}>
                    {security.unacknowledgedCount} new
                  </Text>
                </View>
              ) : null}
            </View>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              {security
                ? `Auto-scan every ${Math.round(security.pollIntervalMs / 1000)}s · Expo Push: ${
                    security.pushTokensCount
                  } device(s) · Blocked: ${security.blockedIps.length}`
                : "Starting security monitor..."}
            </Text>
            {security?.lastPushError ? (
              <Text style={{ color: theme.colors.statusDanger, fontSize: 11 }}>
                Push error: {security.lastPushError}
              </Text>
            ) : security?.lastPushAt ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                Last push sent: {formatShortTime(security.lastPushAt)}
              </Text>
            ) : null}
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Pressable
              accessibilityRole="button"
              onPress={handleQuickSecurityScan}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 8,
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                borderWidth: 1,
              }}
            >
              <Icon name="Search" size={13} color={theme.colors.foreground} />
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                {scanningSecurity ? "Проверка..." : "Проверить"}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              onPress={handleSendTestPush}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 8,
                backgroundColor: theme.colors.surface2,
                borderColor: theme.colors.border,
                borderWidth: 1,
              }}
            >
              <Icon name="Bell" size={13} color={theme.colors.foreground} />
              <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                {sendingTestPush ? "Шлю..." : "Тест Push"}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              onPress={() => handleLaunchCheckAgent()}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 8,
                backgroundColor: theme.colors.accent,
              }}
            >
              <Icon name="Bot" size={13} color={theme.colors.accentForeground} />
              <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}>
                {launchingAgent ? "Запуск..." : "Запустить агента"}
              </Text>
            </Pressable>

            {security && security.unacknowledgedCount > 0 ? (
              <Pressable
                accessibilityRole="button"
                onPress={handleAckAll}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 8,
                  backgroundColor: theme.colors.surface2,
                  borderColor: theme.colors.border,
                  borderWidth: 1,
                }}
              >
                <Icon name="Check" size={13} color={theme.colors.statusSuccess} />
                <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                  Сбросить счётчик
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {security ? (
          <>
            <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600", marginTop: 2 }}>
              Подозрительные IP за 24ч ({security.suspiciousIps24h.length})
            </Text>

            {security.suspiciousIps24h.length === 0 ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                За последние 24 часа подозрительной активности не найдено.
              </Text>
            ) : (
              security.suspiciousIps24h.slice(0, 12).map((item) => {
                const tone = severityColor(item.severity, theme);
                return (
                  <View
                    key={item.ip}
                    style={{
                      paddingTop: 8,
                      borderTopWidth: 1,
                      borderTopColor: theme.colors.border,
                      gap: 4,
                    }}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 8,
                      }}
                    >
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "700" }}>
                          {item.ip}
                        </Text>
                        <Text style={{ color: tone, fontSize: 11, fontWeight: "700" }}>
                          [{item.severity.toUpperCase()}]
                        </Text>
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                          {item.hits24h} req · {item.distinctPaths24h} paths · {formatShortTime(item.lastSeenAt)}
                        </Text>
                        {item.blocked ? (
                          <Text style={{ color: theme.colors.statusSuccess, fontSize: 11, fontWeight: "700" }}>
                            BLOCKED
                          </Text>
                        ) : null}
                      </View>

                      <View style={{ flexDirection: "row", gap: 6 }}>
                        <Pressable
                          accessibilityRole="button"
                          onPress={() => handleLaunchCheckAgent(item)}
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            borderRadius: 6,
                            backgroundColor: theme.colors.surface2,
                            borderColor: theme.colors.border,
                            borderWidth: 1,
                          }}
                        >
                          <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "600" }}>
                            Проверить IP
                          </Text>
                        </Pressable>

                        <Pressable
                          accessibilityRole="button"
                          onPress={() => handleToggleBlock(item.ip, item.blocked, item.reasons[0])}
                          style={{
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            borderRadius: 6,
                            backgroundColor: item.blocked
                              ? theme.colors.surface2
                              : theme.colors.statusDanger,
                            borderColor: theme.colors.border,
                            borderWidth: item.blocked ? 1 : 0,
                          }}
                        >
                          <Text
                            style={{
                              color: item.blocked ? theme.colors.foreground : "#ffffff",
                              fontSize: 11,
                              fontWeight: "600",
                            }}
                          >
                            {blockingIp === item.ip
                              ? "..."
                              : item.blocked
                                ? "Разблок"
                                : "Блок в Qubite"}
                          </Text>
                        </Pressable>
                      </View>
                    </View>

                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                      {item.reasons.join(" · ")}
                      {item.samplePaths.length > 0 ? ` | Пути: ${item.samplePaths.slice(0, 4).join(", ")}` : ""}
                    </Text>
                    {item.userAgent ? (
                      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                        UA: {item.userAgent}
                      </Text>
                    ) : null}
                  </View>
                );
              })
            )}

            {security.activeConnections.length > 0 ? (
              <View style={{ gap: 4, marginTop: 4 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
                  Активные TCP-подключения (:443/:80/:22)
                </Text>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                  {security.activeConnections
                    .slice(0, 8)
                    .map((c) => `${c.ip} (${c.connections}x :${c.ports.join("/")})`)
                    .join(" · ")}
                </Text>
              </View>
            ) : null}

            {security.alerts.length > 0 ? (
              <View style={{ gap: 4, marginTop: 4 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
                  Лента алертов ({security.alerts.length})
                </Text>
                {security.alerts.slice(0, 6).map((alert) => (
                  <Text
                    key={alert.id}
                    numberOfLines={2}
                    style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}
                  >
                    [{formatShortTime(alert.createdAt)}]{" "}
                    <Text style={{ color: severityColor(alert.severity, theme), fontWeight: "600" }}>
                      {alert.title}
                    </Text>
                    {alert.ip ? ` (${alert.ip})` : ""} — {alert.summary}
                    {alert.pushSent ? " [Push ✓]" : ""}
                  </Text>
                ))}
              </View>
            ) : null}

            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, marginTop: 2 }}>
              {security.coverageNote}
            </Text>
          </>
        ) : null}
      </View>

      {stats ? (
        <>
          <MetricCard
            title="CPU Load"
            valueLabel={`${stats.cpuUsedPct.toFixed(1)}%`}
            pct={stats.cpuUsedPct}
            subtitle={`Load average (1m / 5m / 15m): ${stats.loadAvg[0].toFixed(2)} / ${stats.loadAvg[1].toFixed(2)} / ${stats.loadAvg[2].toFixed(2)}`}
            theme={theme}
          />

          <MetricCard
            title="Memory (RAM)"
            valueLabel={`${stats.ramUsedPct.toFixed(1)}%`}
            pct={stats.ramUsedPct}
            subtitle={`${stats.ramUsedGb.toFixed(2)} / ${stats.ramTotalGb.toFixed(2)} GB used${
              stats.swapTotalGb > 0
                ? ` · Swap ${stats.swapUsedGb.toFixed(2)} / ${stats.swapTotalGb.toFixed(2)} GB (${stats.swapUsedPct.toFixed(0)}%)`
                : ""
            }`}
            theme={theme}
          />

          <MetricCard
            title={`Disk (${stats.disk.mount})`}
            valueLabel={`${stats.disk.usedPct.toFixed(1)}%`}
            pct={stats.disk.usedPct}
            subtitle={`${stats.disk.usedGb.toFixed(2)} / ${stats.disk.totalGb.toFixed(2)} GB used · ${stats.disk.freeGb.toFixed(2)} GB free`}
            theme={theme}
          />

          <View
            style={{
              backgroundColor: theme.colors.surface1,
              borderColor: theme.colors.border,
              borderWidth: 1,
              borderRadius: 12,
              padding: 14,
              gap: 10,
            }}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "600" }}>
              Top Processes (by CPU)
            </Text>

            {stats.topProcesses.length === 0 ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                No active processes reported.
              </Text>
            ) : (
              stats.topProcesses.map((proc) => (
                <View
                  key={proc.pid}
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    paddingVertical: 6,
                    borderTopWidth: 1,
                    borderTopColor: theme.colors.border,
                    gap: 8,
                  }}
                >
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text
                      numberOfLines={1}
                      style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}
                    >
                      {proc.name}
                    </Text>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                      PID {proc.pid} · {proc.rssMb.toFixed(0)} MB RSS
                    </Text>
                  </View>

                  <View style={{ alignItems: "flex-end" }}>
                    <Text
                      style={{
                        color: metricToneColor(proc.cpuPct, theme),
                        fontSize: 13,
                        fontWeight: "600",
                      }}
                    >
                      {proc.cpuPct.toFixed(1)}% CPU
                    </Text>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                      {proc.memPct.toFixed(1)}% MEM
                    </Text>
                  </View>
                </View>
              ))
            )}
          </View>
        </>
      ) : null}
    </ScrollView>
  );
}
