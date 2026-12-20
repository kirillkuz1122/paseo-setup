import type { PluginClientContext, PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { ScrollView, SidebarRow, useToast } from "@getpaseo/plugin/client/ui";
import { useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { applyCartRpc, runAuditRpc, stateSub, type AuditState } from "./shared/contracts";

let current: AuditState | null = null;
const subs = new Set<() => void>();
const publish = (s: AuditState) => {
  current = s;
  for (const f of subs) f();
};
const useAuditState = () =>
  useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => current,
  );

const EMPTY = {};

function FooterItem({ openScreen, currentScreen }: PluginSidebarItemProps) {
  useSubscription(stateSub, EMPTY, publish);
  const s = useAuditState();
  const count = s?.pendingCount ?? 0;
  const label = count > 0 ? `Аудит (${count} новых)` : "Пятничный аудит";
  return (
    <SidebarRow
      icon="Sparkles"
      label={label}
      active={currentScreen !== null}
      onPress={() => openScreen({ screenId: "friday-audit" })}
    />
  );
}

function AuditScreen({ theme }: PluginScreenProps) {
  useSubscription(stateSub, EMPTY, publish);
  const state = useAuditState();
  const c = theme.colors;
  const toast = useToast();
  const runAudit = useRpc(runAuditRpc);
  const applyCart = useRpc(applyCartRpc);

  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [cart, setCart] = useState<string[]>([]);
  const [busyRun, setBusyRun] = useState(false);
  const [busyApply, setBusyApply] = useState(false);

  const reports = state?.reports ?? [];
  const report = reports.find((r) => r.id === selectedReportId) ?? reports[0] ?? null;
  const appliedSet = new Set(report?.applied_ids ?? []);

  const toggleItem = (id: string) => {
    setCart((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleRunAudit = async () => {
    setBusyRun(true);
    try {
      const res = await runAudit({});
      toast?.show(res.message);
    } catch (e) {
      toast?.show(`Ошибка: ${String(e)}`);
    } finally {
      setBusyRun(false);
    }
  };

  const handleApply = async () => {
    if (!report || cart.length === 0) return;
    setBusyApply(true);
    try {
      const ids = [...cart];
      setCart([]);
      const res = await applyCart({ reportId: report.id, itemIds: ids });
      toast?.show(res.message);
    } catch (e) {
      toast?.show(`Ошибка: ${String(e)}`);
    } finally {
      setBusyApply(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
      <View
        style={{
          padding: 16,
          borderRadius: 12,
          backgroundColor: c.surface1,
          borderWidth: 1,
          borderColor: c.border,
          gap: 10,
        }}
      >
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: c.foreground, fontSize: 22, fontWeight: "700" }}>
              Корзина пятничного аудита
            </Text>
            <Text style={{ color: c.foregroundMuted, marginTop: 2 }}>
              DeepSeek V4.1 Flash (max) · каждую пятницу в 23:00 (UTC+5)
            </Text>
          </View>
          <Pressable
            onPress={handleRunAudit}
            disabled={busyRun}
            style={{
              paddingHorizontal: 14,
              paddingVertical: 10,
              borderRadius: 10,
              backgroundColor: c.surface2,
              borderWidth: 1,
              borderColor: c.border,
              opacity: busyRun ? 0.6 : 1,
            }}
          >
            {busyRun ? (
              <ActivityIndicator />
            ) : (
              <Text style={{ color: c.foreground, fontWeight: "600" }}>Запустить аудит сейчас</Text>
            )}
          </Pressable>
        </View>

        {reports.length > 1 ? (
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            {reports.slice(0, 6).map((r) => {
              const active = r.id === report?.id;
              return (
                <Pressable
                  key={r.id}
                  onPress={() => {
                    setSelectedReportId(r.id);
                    setCart([]);
                  }}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 8,
                    backgroundColor: active ? c.accent : c.surface2,
                  }}
                >
                  <Text style={{ color: active ? c.accentForeground : c.foreground, fontSize: 12, fontWeight: "600" }}>
                    {r.date} ({r.items.length})
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {report ? (
          <Text style={{ color: c.foreground, lineHeight: 20 }}>{report.summary}</Text>
        ) : (
          <Text style={{ color: c.foregroundMuted }}>Отчётов пока нет — нажми «Запустить аудит сейчас».</Text>
        )}
      </View>

      {report ? (
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            padding: 14,
            borderRadius: 12,
            backgroundColor: c.surface1,
            borderWidth: 1,
            borderColor: cart.length > 0 ? c.accent : c.border,
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>
            В корзине выбрано: {cart.length}
          </Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            {cart.length > 0 ? (
              <Pressable
                onPress={() => setCart([])}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 9,
                  borderRadius: 10,
                  backgroundColor: c.surface2,
                }}
              >
                <Text style={{ color: c.foregroundMuted, fontWeight: "600" }}>Очистить</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={handleApply}
              disabled={cart.length === 0 || busyApply}
              style={{
                paddingHorizontal: 16,
                paddingVertical: 9,
                borderRadius: 10,
                backgroundColor: cart.length > 0 ? c.accent : c.surface2,
                opacity: cart.length === 0 || busyApply ? 0.5 : 1,
              }}
            >
              {busyApply ? (
                <ActivityIndicator />
              ) : (
                <Text style={{ color: cart.length > 0 ? c.accentForeground : c.foregroundMuted, fontWeight: "700" }}>
                  Установить выбранное через Hermes
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      ) : null}

      <View style={{ gap: 12 }}>
        {(report?.items ?? []).map((item) => {
          const inCart = cart.includes(item.id);
          const done = appliedSet.has(item.id);
          return (
            <View
              key={item.id}
              style={{
                padding: 14,
                borderRadius: 12,
                backgroundColor: c.surface1,
                borderWidth: 1,
                borderColor: inCart ? c.accent : c.border,
                opacity: done ? 0.6 : 1,
                gap: 8,
              }}
            >
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
                  {item.id} · {item.category} · эффект: {item.impact} · риск: {item.risk}
                </Text>
                <Pressable
                  onPress={() => toggleItem(item.id)}
                  disabled={done}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: 8,
                    backgroundColor: done ? c.surface2 : inCart ? c.accent : c.surface2,
                  }}
                >
                  <Text
                    style={{
                      color: done ? c.foregroundMuted : inCart ? c.accentForeground : c.foreground,
                      fontSize: 13,
                      fontWeight: "600",
                    }}
                  >
                    {done ? "✓ Установлено" : inCart ? "✓ В корзине" : "+ В корзину"}
                  </Text>
                </Pressable>
              </View>
              <Text style={{ color: c.foreground, fontSize: 16, fontWeight: "700" }}>{item.title}</Text>
              <Text style={{ color: c.foregroundMuted, lineHeight: 19 }}>{item.why}</Text>
            </View>
          );
        })}
      </View>

      {(state?.jobs ?? []).length > 0 ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: c.foreground, fontSize: 16, fontWeight: "700" }}>Задачи выполнения</Text>
          {(state?.jobs ?? []).map((job) => (
            <View
              key={job.id}
              style={{
                padding: 12,
                borderRadius: 10,
                backgroundColor: c.surface1,
                borderWidth: 1,
                borderColor: c.border,
                gap: 6,
              }}
            >
              <Text style={{ color: c.foreground, fontWeight: "600" }}>
                {job.kind} [{job.status}] — {job.title}
              </Text>
              {job.output ? (
                <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{job.output.slice(-1200)}</Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addScreen({ id: "friday-audit", title: "Пятничный аудит", Component: AuditScreen }),
    client.addSidebarFooterItem({ id: "friday-audit", title: "Пятничный аудит", Component: FooterItem }),
  ];
  return () => {
    for (const c of cleanups) c();
  };
}
