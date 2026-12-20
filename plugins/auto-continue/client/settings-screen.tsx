import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  Loading,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import {
  autoContinueSettings,
  DEFAULT_CONTINUE_PROMPT,
  DEFAULT_SETTINGS,
  type AutoContinueSettings,
} from "../shared/settings";

const BUFFER_OPTIONS = [
  { label: "5 секунд", value: "5" },
  { label: "15 секунд (рекомендуется)", value: "15" },
  { label: "30 секунд", value: "30" },
  { label: "60 секунд", value: "60" },
] as const;

const MAX_ATTEMPTS_OPTIONS = [
  { label: "5 попыток", value: "5" },
  { label: "10 попыток", value: "10" },
  { label: "20 попыток", value: "20" },
  { label: "50 попыток", value: "50" },
] as const;

const FALLBACK_MINUTES_OPTIONS = [
  { label: "2 минуты", value: "2" },
  { label: "5 минут", value: "5" },
  { label: "10 минут", value: "10" },
  { label: "15 минут", value: "15" },
] as const;

export function AutoContinueSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(autoContinueSettings);
  const toast = useToast();
  const [promptDraft, setPromptDraft] = useState<string | null>(null);

  if (settings.status === "loading") {
    return <Loading />;
  }

  const values: AutoContinueSettings =
    settings.status === "ready" ? settings.values : DEFAULT_SETTINGS;
  const revision = settings.status === "ready" || settings.status === "invalid" ? settings.revision : "";

  const savePatch = async (patch: Partial<AutoContinueSettings>) => {
    const next: AutoContinueSettings = { ...values, ...patch };
    const ok = await settings.save(next, revision);
    if (ok) toast.show("Настройки сохранены");
    else if (settings.saveError) toast.error(settings.saveError);
  };

  const currentPrompt = promptDraft ?? values.continuePrompt;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 16 }}
    >
      {settings.status === "error" ? (
        <Text style={{ color: theme.colors.statusDanger }}>{settings.error}</Text>
      ) : null}

      <SettingsSection title="Автопродолжение после лимита">
        <SettingsCard>
          <SettingsInput
            label="Текст продолжения"
            hint="Сообщение, которое автоматически отправляется агенту после сброса лимита."
            initialValue={currentPrompt}
            onChangeText={setPromptDraft}
            placeholder={DEFAULT_CONTINUE_PROMPT}
          />
          <SettingsAction
            label="Сохранить текст"
            actionLabel={settings.saving ? "Сохранение..." : "Сохранить"}
            disabled={settings.saving || currentPrompt.trim().length === 0}
            onPress={() => {
              const trimmed = currentPrompt.trim();
              if (!trimmed) return;
              void savePatch({ continuePrompt: trimmed }).then(() => {
                setPromptDraft(null);
              });
            }}
          />
          <SettingsSelect
            label="Пауза после времени сброса"
            hint="Небольшой запас после указанного времени сброса, чтобы квота точно обновилась."
            value={String(values.bufferSeconds)}
            options={BUFFER_OPTIONS}
            disabled={settings.saving}
            onValueChange={(value) => {
              const parsed = Number.parseInt(value, 10);
              if (Number.isFinite(parsed)) void savePatch({ bufferSeconds: parsed });
            }}
          />
          <SettingsSelect
            label="Максимум повторов подряд"
            hint="Защита от бесконечных повторов, если лимит срабатывает много раз подряд."
            value={String(values.maxAttempts)}
            options={MAX_ATTEMPTS_OPTIONS}
            disabled={settings.saving}
            onValueChange={(value) => {
              const parsed = Number.parseInt(value, 10);
              if (Number.isFinite(parsed)) void savePatch({ maxAttempts: parsed });
            }}
          />
          <SettingsSelect
            label="Пауза, если время сброса неизвестно"
            hint="Базовый интервал ожидания (с ростом при повторах), когда провайдер не указал время."
            value={String(values.fallbackRetryMinutes)}
            options={FALLBACK_MINUTES_OPTIONS}
            disabled={settings.saving}
            onValueChange={(value) => {
              const parsed = Number.parseInt(value, 10);
              if (Number.isFinite(parsed)) void savePatch({ fallbackRetryMinutes: parsed });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <View style={{ paddingHorizontal: 4 }}>
        <SettingsAction
          label="Сбросить настройки"
          actionLabel="По умолчанию"
          disabled={settings.saving}
          onPress={() => {
            setPromptDraft(null);
            void settings.reset();
          }}
        />
      </View>
    </ScrollView>
  );
}
