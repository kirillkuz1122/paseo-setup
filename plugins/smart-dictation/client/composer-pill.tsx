import type {
  PluginComposerPillItemProps,
  PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import {
  ComposerPill,
  copyText,
  Icon,
  ScrollView,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { SmartHistoryEntry } from "../shared/contracts";
import { formatDuration, smartDictationStore, useSmartDictationState } from "./dictation-store";

export function SmartDictationPopover({
  theme,
  close,
}: PluginComposerPillPopoverProps) {
  const state = useSmartDictationState();
  const toast = useToast();
  const [history, setHistory] = useState<SmartHistoryEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);

  const refreshHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const entries = await smartDictationStore.loadHistory(15);
      setHistory(entries);
    } catch {
      // ignore
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory, state.phase]);

  return (
    <View
      style={{
        width: 400,
        maxWidth: "100%",
        maxHeight: 500,
        padding: 14,
        gap: 12,
        backgroundColor: theme.colors.surface0,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
          <Icon name="Sparkles" size={16} color={theme.colors.accent} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 14 }}>
              Умная диктовка (DeepSeek)
            </Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }} numberOfLines={1}>
              {state.summary || "ASR + очистка и команды правки"}
            </Text>
          </View>
        </View>

        {state.canUndo ? (
          <Pressable
            onPress={() => {
              if (smartDictationStore.undo()) {
                toast.show("Откачено к предыдущему тексту");
                close();
              }
            }}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: theme.colors.surface2,
              opacity: pressed ? 0.8 : 1,
            })}
          >
            <Icon name="RotateCcw" size={13} color={theme.colors.foreground} />
            <Text style={{ color: theme.colors.foreground, fontWeight: "600", fontSize: 12 }}>
              Откатить
            </Text>
          </Pressable>
        ) : null}
      </View>

      {state.rawText.trim().length > 0 || state.finalText.trim().length > 0 ? (
        <View
          style={{
            padding: 10,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface1,
            gap: 8,
          }}
        >
          {state.rawText.trim().length > 0 && state.rawText !== state.finalText ? (
            <View style={{ gap: 2 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
                СЫРОЙ ASR:
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                {state.rawText}
              </Text>
            </View>
          ) : null}

          <View style={{ gap: 2 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
              ИТОГ (DEEPSEEK):
            </Text>
            <Text style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 19 }}>
              {state.finalText || "(поле очищено)"}
            </Text>
          </View>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {state.rawText.trim().length > 0 && state.rawText !== state.finalText ? (
              <Pressable
                onPress={() => {
                  if (smartDictationStore.applyRaw()) {
                    toast.show("Подставлен сырой ASR");
                    close();
                  }
                }}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  backgroundColor: theme.colors.surface2,
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>Взять сырой ASR</Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => {
                void smartDictationStore.improveCurrent().then((ok) => {
                  if (ok) toast.show("Улучшено повторно");
                });
              }}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 6,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>Улучшить ещё раз</Text>
            </Pressable>

            {state.finalText.trim().length > 0 ? (
              <Pressable
                onPress={() => {
                  void copyText(state.finalText).then(() => toast.show("Скопировано"));
                }}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 6,
                  backgroundColor: theme.colors.surface2,
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>Копировать</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}

      <View style={{ gap: 6, flexShrink: 1 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" }}>
          ИСТОРИЯ ОБРАБОТОК
        </Text>
        <ScrollView style={{ maxHeight: 220 }} contentContainerStyle={{ gap: 6 }}>
          {loadingHistory && history.length === 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Загрузка…</Text>
          ) : history.length === 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              Пока пусто.
            </Text>
          ) : (
            history.map((entry) => (
              <View
                key={entry.id}
                style={{
                  padding: 8,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  gap: 5,
                }}
              >
                <Text
                  style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 17 }}
                  numberOfLines={3}
                >
                  {entry.finalText || "(поле очищено)"}
                </Text>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                    {entry.summary}
                  </Text>
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <Pressable
                      onPress={() => {
                        if (smartDictationStore.insertText(entry.finalText)) {
                          toast.show("Вставлено в поле ввода");
                          close();
                        }
                      }}
                      style={{
                        paddingHorizontal: 7,
                        paddingVertical: 3,
                        borderRadius: 5,
                        backgroundColor: theme.colors.surface2,
                      }}
                    >
                      <Text style={{ color: theme.colors.foreground, fontSize: 11 }}>Вставить</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        void smartDictationStore.deleteHistoryEntry(entry.id).then(() => refreshHistory());
                      }}
                      style={{
                        paddingHorizontal: 6,
                        paddingVertical: 3,
                        borderRadius: 5,
                      }}
                    >
                      <Icon name="Trash2" size={12} color={theme.colors.foregroundMuted} />
                    </Pressable>
                  </View>
                </View>
              </View>
            ))
          )}
        </ScrollView>
      </View>
    </View>
  );
}

export function SmartDictationComposerPill({
  openPopover,
}: PluginComposerPillItemProps) {
  const state = useSmartDictationState();

  if (state.phase === "idle") {
    return null;
  }

  let icon = "Sparkles";
  let label = state.summary || "Умная диктовка";
  if (state.phase === "listening") {
    icon = "Mic";
    label = `● ${formatDuration(state.elapsedSec)} · Слушаю…`;
  } else if (state.phase === "processing") {
    icon = "Loader2";
    label = state.summary || "ASR → DeepSeek…";
  } else if (state.phase === "error") {
    icon = "AlertTriangle";
    label = `Ошибка: ${(state.error ?? "").slice(0, 36)}`;
  } else if (state.phase === "ready") {
    label = state.canUndo ? `✨ ${state.summary} (↩)` : `✨ ${state.summary}`;
  }

  return (
    <ComposerPill
      icon={icon}
      label={label}
      title="Открыть детали Было/Стало, Undo и историю"
      onPress={() => openPopover(SmartDictationPopover)}
    />
  );
}
