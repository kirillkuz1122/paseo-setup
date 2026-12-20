import type { PluginClientContext } from "@getpaseo/plugin/client";
import { SmartDictationComposerItem } from "./client/composer-item";
import { SmartDictationComposerPill } from "./client/composer-pill";
import { smartDictationStore } from "./client/dictation-store";
import { SmartDictationSettingsScreen } from "./client/settings-screen";

export default function contribute(client: PluginClientContext) {
  const stopStore = smartDictationStore.connect(client);

  const cleanups = [
    client.addComposerItem({
      id: "smart-dictation-button",
      Component: SmartDictationComposerItem,
    }),
    client.addComposerPillItem({
      id: "smart-dictation-status",
      title: "Умная диктовка",
      Component: SmartDictationComposerPill,
    }),
    client.addAction({
      id: "toggle-smart-dictation",
      title: "Умная диктовка (DeepSeek): запись / стоп",
      icon: "Sparkles",
      context: "global",
      run: async () => {
        await smartDictationStore.toggleRecord();
      },
    }),
    client.addAction({
      id: "improve-prompt",
      title: "Улучшить текст в поле ввода через DeepSeek",
      icon: "Wand2",
      context: "global",
      run: async () => {
        await smartDictationStore.improveCurrent();
      },
    }),
    client.addAction({
      id: "undo-smart-dictation",
      title: "Умная диктовка: откатить последнюю правку",
      icon: "RotateCcw",
      context: "global",
      run: () => {
        smartDictationStore.undo();
      },
    }),
    client.addKeybinding({
      action: "toggle-smart-dictation",
      combo: "Mod+Shift+D",
    }),
    client.addKeybinding({
      action: "improve-prompt",
      combo: "Mod+Shift+E",
    }),
    client.addCommandCenterItem({
      id: "smart-dictation-toggle",
      action: "toggle-smart-dictation",
      keywords: [
        "mic",
        "voice",
        "dictation",
        "deepseek",
        "smart",
        "диктовка",
        "умная",
        "голос",
        "дипсик",
      ],
    }),
    client.addCommandCenterItem({
      id: "smart-dictation-improve",
      action: "improve-prompt",
      keywords: ["improve", "clean", "deepseek", "улучшить", "очистить", "промпт"],
    }),
    client.addCommandCenterItem({
      id: "smart-dictation-settings",
      title: "Настройки умной диктовки (DeepSeek)",
      icon: "Sparkles",
      keywords: ["dictation", "deepseek", "settings", "диктовка", "настройки", "словарь"],
      context: "global",
      onSelect: ({ openSettings }) => {
        openSettings("smart-dictation-settings");
      },
    }),
    client.addSettingsScreen({
      id: "smart-dictation-settings",
      title: "Умная диктовка",
      icon: "Sparkles",
      Component: SmartDictationSettingsScreen,
    }),
  ];

  return () => {
    stopStore();
    for (const cleanup of cleanups) cleanup();
  };
}
