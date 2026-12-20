import type {
  PluginComposerPillItemProps,
  PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { useRpc, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { ComposerPill, Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";
import {
  getTransferInfoRpc,
  transferSessionRpc,
  type TargetProfile,
  type TransferInfo,
  type TransferMode,
} from "../shared/contracts";

function groupByProvider(profiles: TargetProfile[]): Array<{ label: string; provider: string; items: TargetProfile[] }> {
  const map = new Map<string, { label: string; provider: string; items: TargetProfile[] }>();
  for (const p of profiles) {
    let group = map.get(p.provider);
    if (!group) {
      group = { label: p.providerLabel, provider: p.provider, items: [] };
      map.set(p.provider, group);
    }
    group.items.push(p);
  }
  return Array.from(map.values());
}

export function TransferPopover({
  theme,
  workspaceId,
  agentId,
  close,
}: PluginComposerPillPopoverProps) {
  const c = theme.colors;
  const toast = useToast();
  const layout = useWorkspaceLayout(workspaceId);
  const getInfo = useRpc(getTransferInfoRpc);
  const doTransfer = useRpc(transferSessionRpc);

  const [info, setInfo] = useState<TransferInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [mode, setMode] = useState<TransferMode>("smart");
  const [note, setNote] = useState("");
  const [archiveOld, setArchiveOld] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await getInfo({ agentId });
      setInfo(res);
      // Preselect the first profile from a DIFFERENT provider (e.g. Antigravity -> Codex)
      const diff = res.profiles.find((p) => p.provider !== res.provider);
      const first = diff ?? res.profiles[0];
      if (first) setSelectedProfileId(first.id);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [agentId, getInfo]);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => groupByProvider(info?.profiles ?? []), [info?.profiles]);
  const selectedProfile = useMemo(
    () => (info?.profiles ?? []).find((p) => p.id === selectedProfileId) ?? null,
    [info?.profiles, selectedProfileId],
  );

  const handleTransfer = async () => {
    if (!selectedProfile || busy) return;
    setBusy(true);
    setStatusText(
      mode === "smart"
        ? "Читаю историю и сжимаю контекст через DeepSeek V4.1 Flash (max)…"
        : "Копирую историю и создаю новую сессию…",
    );
    try {
      const res = await doTransfer({
        agentId,
        targetProfileId: selectedProfile.id,
        mode,
        note,
        archiveOld,
        sendImmediately: true,
      });

      toast?.show(res.message);

      // Open & focus the newly created agent tab in the same workspace
      try {
        const currentTab = layout.get().tabs.find((t) => t.params?.agentId === agentId);
        const agentPanelId = currentTab?.panelId || "paseo/agent";
        layout.open(
          { panelId: agentPanelId, params: { agentId: res.newAgentId } },
          { placement: { type: "focused" }, intent: "reveal" },
        );
      } catch {
        // If panel id differs on older client, the new agent is still visible in the workspace sidebar
      }
      close();
    } catch (err) {
      toast?.show(`Ошибка переноса: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
      setStatusText("");
    }
  };

  return (
    <View
      style={{
        width: 440,
        maxWidth: "100%",
        maxHeight: 560,
        padding: 14,
        gap: 12,
        backgroundColor: c.surface0,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <Icon name="ArrowLeftRight" size={16} color={c.accent} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: c.foreground, fontWeight: "700", fontSize: 14 }}>
              Перенести сессию в другой агент
            </Text>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }} numberOfLines={1}>
              {info
                ? `Сейчас: ${info.provider}${info.model ? ` / ${info.model}` : ""} · ${info.messageCount} сообщ.`
                : "Загружаю профили…"}
            </Text>
          </View>
        </View>
        <Pressable
          onPress={close}
          style={{
            paddingHorizontal: 8,
            paddingVertical: 4,
            borderRadius: 6,
            backgroundColor: c.surface2,
          }}
        >
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>✕</Text>
        </Pressable>
      </View>

      {loading ? (
        <View style={{ paddingVertical: 28, alignItems: "center", gap: 8 }}>
          <ActivityIndicator color={c.accent} />
          <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>Читаю доступных агентов…</Text>
        </View>
      ) : loadError ? (
        <View style={{ padding: 12, borderRadius: 10, backgroundColor: c.surface1, gap: 8 }}>
          <Text style={{ color: c.foreground, fontSize: 12 }}>Ошибка: {loadError}</Text>
          <Pressable
            onPress={() => void load()}
            style={{
              alignSelf: "flex-start",
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: c.surface2,
            }}
          >
            <Text style={{ color: c.foreground, fontSize: 12 }}>Повторить</Text>
          </Pressable>
        </View>
      ) : (
        <ScrollView style={{ maxHeight: 330 }} contentContainerStyle={{ gap: 12 }}>
          <View style={{ gap: 8 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
              КУДА ПЕРЕНЕСТИ
            </Text>
            {groups.map((group) => (
              <View key={group.provider} style={{ gap: 6 }}>
                <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{group.label}</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {group.items.map((prof) => {
                    const isSelected = prof.id === selectedProfileId;
                    const isSameCurrent =
                      info?.provider === prof.provider && info?.model === prof.model;
                    return (
                      <Pressable
                        key={prof.id}
                        disabled={busy}
                        onPress={() => setSelectedProfileId(prof.id)}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: isSelected ? c.accent : c.border,
                          backgroundColor: isSelected ? c.surface2 : c.surface1,
                          opacity: busy ? 0.6 : 1,
                        }}
                      >
                        <Text
                          style={{
                            color: isSelected ? c.foreground : c.foregroundMuted,
                            fontSize: 12,
                            fontWeight: isSelected ? "700" : "500",
                          }}
                        >
                          {prof.name}
                          {isSameCurrent ? " (текущий)" : ""}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ))}
          </View>

          <View style={{ gap: 6 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
              РЕЖИМ ПЕРЕНОСА КОНТЕКСТА
            </Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Pressable
                disabled={busy}
                onPress={() => setMode("smart")}
                style={{
                  flex: 1,
                  padding: 9,
                  borderRadius: 9,
                  borderWidth: 1,
                  borderColor: mode === "smart" ? c.accent : c.border,
                  backgroundColor: mode === "smart" ? c.surface2 : c.surface1,
                }}
              >
                <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>
                  ✨ Умный (DeepSeek max)
                </Text>
                <Text style={{ color: c.foregroundMuted, fontSize: 11, marginTop: 2 }}>
                  Сжимает весь чат в точный handoff + ссылка на полный лог
                </Text>
              </Pressable>
              <Pressable
                disabled={busy}
                onPress={() => setMode("raw")}
                style={{
                  flex: 1,
                  padding: 9,
                  borderRadius: 9,
                  borderWidth: 1,
                  borderColor: mode === "raw" ? c.accent : c.border,
                  backgroundColor: mode === "raw" ? c.surface2 : c.surface1,
                }}
              >
                <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "600" }}>
                  ⚡ Быстрый (без сжатия)
                </Text>
                <Text style={{ color: c.foregroundMuted, fontSize: 11, marginTop: 2 }}>
                  Мгновенно копирует последние сообщения как есть
                </Text>
              </Pressable>
            </View>
          </View>

          <View style={{ gap: 6 }}>
            <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
              ДОП. ИНСТРУКЦИЯ НОВОМУ АГЕНТУ (НЕОБЯЗАТЕЛЬНО)
            </Text>
            <TextInput
              value={note}
              onChangeText={setNote}
              editable={!busy}
              placeholder="Например: продолжай с шага 3 и сделай рефакторинг…"
              placeholderTextColor={c.foregroundMuted}
              multiline
              style={{
                minHeight: 54,
                maxHeight: 110,
                paddingHorizontal: 10,
                paddingVertical: 8,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: c.border,
                backgroundColor: c.surface1,
                color: c.foreground,
                fontSize: 12,
              }}
            />
          </View>

          <Pressable
            disabled={busy}
            onPress={() => setArchiveOld((v) => !v)}
            style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2 }}
          >
            <View
              style={{
                width: 16,
                height: 16,
                borderRadius: 4,
                borderWidth: 1,
                borderColor: archiveOld ? c.accent : c.border,
                backgroundColor: archiveOld ? c.accent : "transparent",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {archiveOld ? (
                <Text style={{ color: "#fff", fontSize: 10, fontWeight: "700" }}>✓</Text>
              ) : null}
            </View>
            <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>
              Архивировать старую сессию после переноса
            </Text>
          </Pressable>
        </ScrollView>
      )}

      {statusText ? (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            padding: 10,
            borderRadius: 8,
            backgroundColor: c.surface1,
          }}
        >
          <ActivityIndicator size="small" color={c.accent} />
          <Text style={{ color: c.foreground, fontSize: 12, flex: 1 }}>{statusText}</Text>
        </View>
      ) : null}

      <Pressable
        disabled={busy || loading || !selectedProfile}
        onPress={() => void handleTransfer()}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          paddingVertical: 10,
          paddingHorizontal: 14,
          borderRadius: 10,
          backgroundColor: c.accent,
          opacity: busy || loading || !selectedProfile ? 0.5 : pressed ? 0.85 : 1,
        })}
      >
        <Icon name="ArrowLeftRight" size={14} color="#ffffff" />
        <Text style={{ color: "#ffffff", fontWeight: "700", fontSize: 13 }}>
          {busy
            ? "Переношу…"
            : selectedProfile
              ? `Перенести в ${selectedProfile.providerLabel} · ${selectedProfile.name}`
              : "Выбери агента"}
        </Text>
      </Pressable>
    </View>
  );
}

export function TransferComposerPill({ openPopover }: PluginComposerPillItemProps) {
  return (
    <ComposerPill
      icon="ArrowLeftRight"
      label="Перенести"
      onPress={() => openPopover(TransferPopover)}
    />
  );
}
