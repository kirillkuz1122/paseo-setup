import {
  useActionHandler,
  useComposer,
  type PluginComposerItemProps,
} from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { Pressable, Text, View } from "react-native";
import { formatDuration, smartDictationStore, useSmartDictationState } from "./dictation-store";

export function SmartDictationComposerItem({ theme, layout }: PluginComposerItemProps) {
  const composer = useComposer();
  const state = useSmartDictationState();
  const toast = useToast();

  useEffect(() => {
    smartDictationStore.bindComposer(composer);
  }, [composer]);

  const handleToggleRecord = () => {
    void smartDictationStore.toggleRecord({ composer }).then(() => {
      const snap = smartDictationStore.getSnapshot();
      if (snap.phase === "error" && snap.error) {
        toast.error(snap.error);
      }
    });
  };

  const handleImprove = () => {
    if (!composer.prompt.trim()) {
      toast.show("Сначала введи или надиктуй текст");
      return;
    }
    void smartDictationStore.improveCurrent(composer).then((ok) => {
      const snap = smartDictationStore.getSnapshot();
      if (!ok && snap.phase === "error" && snap.error) {
        toast.error(snap.error);
      } else if (ok && snap.summary) {
        toast.show(snap.summary);
      }
    });
  };

  useActionHandler("toggle-smart-dictation", () => {
    handleToggleRecord();
  });

  useActionHandler("improve-prompt", () => {
    handleImprove();
  });

  useActionHandler("undo-smart-dictation", () => {
    if (smartDictationStore.undo(composer)) {
      toast.show("Текст откачен");
    }
  });

  const isListening = state.phase === "listening";
  const isProcessing = state.phase === "processing";
  const hasPrompt = composer.prompt.trim().length > 0;

  const recBg = isListening
    ? theme.colors.statusDanger
    : isProcessing
      ? theme.colors.surface2
      : theme.colors.surface2;
  const recFg = isListening ? "#ffffff" : theme.colors.foreground;
  const recBorder = isListening ? theme.colors.statusDanger : theme.colors.border;

  const recLabel = isListening
    ? `Стоп ${formatDuration(state.elapsedSec)}`
    : isProcessing
      ? "DeepSeek…"
      : layout.compact
        ? "Умная"
        : "Умная";

  const bar1 = Math.max(4, Math.round(4 + state.level * 10));
  const bar2 = Math.max(4, Math.round(4 + state.level * 14));
  const bar3 = Math.max(4, Math.round(4 + state.level * 8));

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Pressable
        onPress={handleToggleRecord}
        disabled={isProcessing}
        accessibilityRole="button"
        accessibilityLabel={
          isListening ? "Остановить умную диктовку" : "Начать умную диктовку (DeepSeek)"
        }
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: recBorder,
          backgroundColor: recBg,
          opacity: isProcessing ? 0.65 : pressed ? 0.8 : 1,
        })}
      >
        {isListening ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 2,
              height: 14,
            }}
          >
            <View style={{ width: 2.5, height: bar1, borderRadius: 2, backgroundColor: recFg }} />
            <View style={{ width: 2.5, height: bar2, borderRadius: 2, backgroundColor: recFg }} />
            <View style={{ width: 2.5, height: bar3, borderRadius: 2, backgroundColor: recFg }} />
          </View>
        ) : (
          <Icon name={isProcessing ? "Loader2" : "Sparkles"} size={14} color={recFg} />
        )}
        <Text
          style={{
            color: recFg,
            fontSize: 12,
            fontWeight: "600",
          }}
          numberOfLines={1}
        >
          {recLabel}
        </Text>
      </Pressable>

      {hasPrompt && !isListening ? (
        <Pressable
          onPress={handleImprove}
          disabled={isProcessing}
          accessibilityRole="button"
          accessibilityLabel="Улучшить и очистить текст в поле ввода через DeepSeek"
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 4,
            paddingHorizontal: 8,
            paddingVertical: 5,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: theme.colors.border,
            backgroundColor: theme.colors.surface2,
            opacity: isProcessing ? 0.5 : pressed ? 0.8 : 1,
          })}
        >
          <Icon name="Wand2" size={13} color={theme.colors.foreground} />
        </Pressable>
      ) : null}
    </View>
  );
}
