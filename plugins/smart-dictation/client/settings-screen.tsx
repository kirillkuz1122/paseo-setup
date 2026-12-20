import { useRpc, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  copyText,
  Loading,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  historyDeleteRpc,
  historyListRpc,
  testPipelineRpc,
  type SmartHistoryEntry,
} from "../shared/contracts";
import {
  DEFAULT_SETTINGS,
  smartDictationSettings,
  type SmartDictationMode,
  type SmartDictationModel,
  type SmartDictationSettings,
} from "../shared/settings";

const MODE_OPTIONS: readonly { label: string; value: SmartDictationMode }[] = [
  { label: "Умный редактор (очистка + самоисправления + команды)", value: "smart" },
  { label: "Только очистка (убрать «ну/типа/короче» и поправить термины)", value: "clean" },
  { label: "Чёткое ТЗ (всегда структурировать промпт)", value: "structured" },
];

const MODEL_OPTIONS: readonly { label: string; value: SmartDictationModel }[] = [
  { label: "DeepSeek V4.1 Flash (быстрая, рекомендуется)", value: "deepseek-v4.1-flash" },
  { label: "DeepSeek V4 Flash", value: "deepseek-v4-flash" },
  { label: "DeepSeek V4 Pro", value: "deepseek-v4-pro" },
  { label: "GigaChat 4 708B", value: "GigaChat-4-708B-A41B" },
];

export function SmartDictationSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(smartDictationSettings);
  const testPipeline = useRpc(testPipelineRpc);
  const fetchHistory = useRpc(historyListRpc);
  const deleteHistory = useRpc(historyDeleteRpc);
  const toast = useToast();

  const [glossaryDraft, setGlossaryDraft] = useState<string | null>(null);
  const [instructionsDraft, setInstructionsDraft] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testMessage, setTestMessage] = useState<string | null>(null);
  const [history, setHistory] = useState<SmartHistoryEntry[]>([]);

  const reloadHistory = useCallback(async () => {
    try {
      const res = await fetchHistory({ limit: 20 });
      setHistory(res.entries);
    } catch {
      // ignore
    }
  }, [fetchHistory]);

  useEffect(() => {
    void reloadHistory();
  }, [reloadHistory]);

  if (settings.status === "loading") {
    return <Loading />;
  }

  const values: SmartDictationSettings =
    settings.status === "ready" ? settings.values : DEFAULT_SETTINGS;
  const revision =
    settings.status === "ready" || settings.status === "invalid" ? settings.revision : "";

  const savePatch = async (patch: Partial<SmartDictationSettings>) => {
    const next: SmartDictationSettings = { ...values, ...patch };
    const ok = await settings.save(next, revision);
    if (ok) {
      toast.show("Настройки сохранены");
    } else if (settings.saveError) {
      toast.error(settings.saveError);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setTestMessage(null);
    try {
      const res = await testPipeline({});
      setTestMessage(res.detail);
      if (res.ok) toast.show("ds-free готов");
      else toast.error(res.detail);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestMessage(msg);
      toast.error(msg);
    } finally {
      setTesting(false);
    }
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 16 }}
    >
      {settings.status === "error" ? (
        <Text style={{ color: theme.colors.statusDanger }}>{settings.error}</Text>
      ) : null}

      <SettingsSection title="Движок ds-free (ASR + DeepSeek)">
        <SettingsCard>
          <SettingsSelect
            label="Режим обработки"
            hint="В «Умном редакторе» понимает команды правки («очисти всё», «удали последнее», «замени…»)."
            value={values.mode}
            options={MODE_OPTIONS}
            disabled={settings.saving}
            onValueChange={(mode) => {
              void savePatch({ mode });
            }}
          />

          <SettingsSelect
            label="Модель для очистки и правки"
            hint="Работает через локальный ds-free без лимитов; DeepSeek V4.1 Flash отвечает быстрее всех."
            value={values.model}
            options={MODEL_OPTIONS}
            disabled={settings.saving}
            onValueChange={(model) => {
              void savePatch({ model });
            }}
          />

          <SettingsAction
            label="Проверка подключения к ds-free"
            hint={testMessage ?? "Проверит sidecar (:4011) и LiteLLM DeepSeek (:4000)."}
            actionLabel={testing ? "Проверка…" : "Проверить"}
            disabled={testing}
            onPress={() => {
              void runTest();
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Свой словарь и стиль">
        <SettingsCard>
          <SettingsInput
            label="Словарь проектов и терминов"
            hint="Названия, которые ASR может коверкать (через запятую): Qubite, Paseo, Caddy, Herdr…"
            initialValue={glossaryDraft ?? values.customGlossary}
            onChangeText={setGlossaryDraft}
            placeholder="Qubite, Paseo, Caddy, DeepSeek…"
          />

          <SettingsInput
            label="Дополнительные правила"
            hint="Например: «всегда пиши на ты», «разбивай длинные задачи по пунктам»."
            initialValue={instructionsDraft ?? values.customInstructions}
            onChangeText={setInstructionsDraft}
            placeholder="Например: формулируй кратко и по делу…"
          />

          <SettingsAction
            label="Сохранить словарь и правила"
            actionLabel={settings.saving ? "Сохранение…" : "Сохранить"}
            disabled={settings.saving}
            onPress={() => {
              void savePatch({
                customGlossary: (glossaryDraft ?? values.customGlossary).trim(),
                customInstructions: (instructionsDraft ?? values.customInstructions).trim(),
              });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="История умной диктовки">
        <SettingsCard>
          <View style={{ padding: 12, gap: 10 }}>
            {history.length === 0 ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                Пока пусто. Все обработки сохраняются здесь.
              </Text>
            ) : (
              history.map((entry) => (
                <View
                  key={entry.id}
                  style={{
                    padding: 10,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                    gap: 6,
                  }}
                >
                  {entry.rawText && entry.rawText !== entry.finalText ? (
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
                      ASR: {entry.rawText}
                    </Text>
                  ) : null}
                  <Text style={{ color: theme.colors.foreground, fontSize: 13, lineHeight: 19 }}>
                    {entry.finalText || "(поле очищено)"}
                  </Text>
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
                      {new Date(entry.createdAt).toLocaleString()} · {entry.summary}
                    </Text>
                    <View style={{ flexDirection: "row", gap: 8 }}>
                      {entry.finalText ? (
                        <Pressable
                          onPress={() => {
                            void copyText(entry.finalText).then(() => toast.show("Скопировано"));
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
                      <Pressable
                        onPress={() => {
                          void deleteHistory({ id: entry.id }).then(() => reloadHistory());
                        }}
                        style={{
                          paddingHorizontal: 8,
                          paddingVertical: 4,
                          borderRadius: 6,
                          backgroundColor: theme.colors.surface2,
                        }}
                      >
                        <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>Удалить</Text>
                      </Pressable>
                    </View>
                  </View>
                </View>
              ))
            )}
          </View>
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
