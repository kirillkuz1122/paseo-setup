import type { PluginServerContext } from "@getpaseo/plugin/server";
import { getTransferInfoRpc, transferSessionRpc } from "./shared/contracts";
import {
  buildHandoffPrompt,
  collectTimelineMessages,
  readAvailableProfiles,
  saveTranscriptFile,
} from "./server/handoff";

function stripTransferPrefix(title: string): string {
  return title.replace(/^⇄\s*/, "").trim();
}

export default function contribute(server: PluginServerContext) {
  server.handle(getTransferInfoRpc, async ({ agentId }, { paseo }) => {
    const refreshed = await paseo.agents.ref(agentId).refresh();
    if (!refreshed) {
      throw new Error("Текущая сессия не найдена");
    }
    const agent = refreshed.agent;
    const [profiles, messages] = await Promise.all([
      readAvailableProfiles(paseo),
      collectTimelineMessages(paseo, agentId).catch(() => []),
    ]);
    const chatCount = messages.filter((m) => m.role !== "tool").length;

    return {
      agentId: agent.id,
      workspaceId: agent.workspaceId ?? "",
      title: agent.title || "Без названия",
      provider: agent.provider,
      model: agent.model || "",
      messageCount: chatCount,
      profiles,
    };
  });

  server.handle(transferSessionRpc, async (input, { paseo }) => {
    const refreshed = await paseo.agents.ref(input.agentId).refresh();
    if (!refreshed) {
      throw new Error("Исходная сессия не найдена");
    }
    const source = refreshed.agent;
    if (!source.workspaceId) {
      throw new Error("У исходной сессии нет workspace — перенос невозможен");
    }

    const profiles = await readAvailableProfiles(paseo);
    const target = profiles.find((p) => p.id === input.targetProfileId);
    if (!target) {
      throw new Error("Выбранный профиль агента не найден или недоступен");
    }

    const messages = await collectTimelineMessages(paseo, source.id);
    const sourceLabel = source.model ? `${source.provider}/${source.model}` : source.provider;
    const targetLabel = `${target.providerLabel} · ${target.name}`;
    const baseTitle = stripTransferPrefix(source.title || "Сессия");
    const newTitle = `⇄ [${target.name}] ${baseTitle}`.slice(0, 90);

    const transcriptPath = await saveTranscriptFile(source.id, baseTitle, sourceLabel, messages);

    const { prompt, usedSmart } = await buildHandoffPrompt({
      title: baseTitle,
      sourceLabel,
      targetLabel,
      mode: input.mode,
      messages,
      transcriptPath,
      note: input.note,
    });

    const providerSpec = target.model.includes("/")
      ? `${target.provider}/${target.model}`
      : `${target.provider}/${target.model}`;

    const handle = await paseo.workspaces.ref(source.workspaceId).agents.create({
      config: {
        provider: providerSpec,
        ...(target.modeId ? { modeId: target.modeId } : {}),
        ...(target.thinkingOptionId ? { thinkingOptionId: target.thinkingOptionId } : {}),
      },
      title: newTitle,
      ...(input.sendImmediately ? { prompt } : {}),
      labels: {
        "session-transfer.from": source.id,
        "session-transfer.fromProvider": source.provider,
      },
      metadata: {
        "session-transfer": {
          fromAgentId: source.id,
          fromProvider: source.provider,
          fromModel: source.model ?? "",
          transcriptPath,
          mode: usedSmart ? "smart" : "raw",
          transferredAt: new Date().toISOString(),
        },
      },
    });

    if (input.archiveOld) {
      await paseo.agents.ref(source.id).archive().catch(() => {});
    }

    return {
      ok: true,
      newAgentId: handle.id,
      newTitle,
      targetLabel,
      transcriptPath,
      message: usedSmart
        ? `Перенесено в ${targetLabel} (сжато DeepSeek V4.1 Flash max)`
        : `Перенесено в ${targetLabel} (быстрый перенос)`,
    };
  });

  return () => {};
}
