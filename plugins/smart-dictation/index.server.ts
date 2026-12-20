import { randomUUID } from "node:crypto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { HistoryStore } from "./server/history-store";
import { editPromptWithDeepSeek, encodePcm16ToWav, testDsFreePipeline, transcribeWithDsFree } from "./server/pipeline";
import {
  historyDeleteRpc,
  historyListRpc,
  improveTextRpc,
  processAudioRpc,
  testPipelineRpc,
} from "./shared/contracts";
import { DEFAULT_SETTINGS, smartDictationSettings, type SmartDictationSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(smartDictationSettings);
  const history = new HistoryStore();
  void history.load();

  const readSettings = async (): Promise<SmartDictationSettings> => {
    const state = await settings.read().catch(() => null);
    return state?.status === "ready" ? state.values : DEFAULT_SETTINGS;
  };

  server.handle(processAudioRpc, async (input) => {
    try {
      const currentSettings = await readSettings();
      const pcm = Buffer.from(input.audioBase64, "base64");
      if (pcm.length < 320) {
        return {
          ok: true,
          rawText: "",
          finalText: input.currentPrompt,
          action: "noop" as const,
          summary: "Слишком короткая запись",
        };
      }
      const wav = encodePcm16ToWav(pcm, input.sampleRate);
      const rawText = await transcribeWithDsFree(wav);
      if (!rawText.trim()) {
        return {
          ok: true,
          rawText: "",
          finalText: input.currentPrompt,
          action: "noop" as const,
          summary: "Речь не распознана",
        };
      }
      const edited = await editPromptWithDeepSeek({
        settings: currentSettings,
        currentPrompt: input.currentPrompt,
        spokenText: rawText,
      });
      const entryId = randomUUID();
      await history.add({
        id: entryId,
        agentId: input.agentId ?? null,
        workspaceId: input.workspaceId ?? null,
        rawText,
        finalText: edited.finalText,
        previousPrompt: input.currentPrompt,
        action: edited.action,
        summary: edited.summary,
        mode: currentSettings.mode,
        model: currentSettings.model,
      });
      return {
        ok: true,
        rawText,
        finalText: edited.finalText,
        action: edited.action,
        summary: edited.summary,
        entryId,
      };
    } catch (err) {
      return {
        ok: false,
        rawText: "",
        finalText: input.currentPrompt,
        action: "noop" as const,
        summary: "Ошибка обработки",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  server.handle(improveTextRpc, async (input) => {
    try {
      if (!input.currentPrompt.trim()) {
        return {
          ok: true,
          rawText: "",
          finalText: "",
          action: "noop" as const,
          summary: "Поле ввода пустое",
        };
      }
      const currentSettings = await readSettings();
      const edited = await editPromptWithDeepSeek({
        settings: currentSettings,
        currentPrompt: input.currentPrompt,
        modeOverride: "improve_existing",
      });
      const entryId = randomUUID();
      await history.add({
        id: entryId,
        agentId: input.agentId ?? null,
        workspaceId: input.workspaceId ?? null,
        rawText: input.currentPrompt,
        finalText: edited.finalText,
        previousPrompt: input.currentPrompt,
        action: edited.action,
        summary: edited.summary,
        mode: currentSettings.mode,
        model: currentSettings.model,
      });
      return {
        ok: true,
        rawText: input.currentPrompt,
        finalText: edited.finalText,
        action: edited.action,
        summary: edited.summary,
        entryId,
      };
    } catch (err) {
      return {
        ok: false,
        rawText: input.currentPrompt,
        finalText: input.currentPrompt,
        action: "noop" as const,
        summary: "Ошибка улучшения",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  server.handle(historyListRpc, async ({ limit }) => {
    const entries = await history.list(limit ?? 20);
    return { entries };
  });

  server.handle(historyDeleteRpc, async ({ id }) => {
    const ok = await history.remove(id);
    return { ok };
  });

  server.handle(testPipelineRpc, async () => testDsFreePipeline());

  return () => {};
}
