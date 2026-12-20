import type { PluginPaseoApi, WorkspaceRef } from "@getpaseo/plugin/client";
import type { ToastApi } from "@getpaseo/plugin/client/ui";
import type { SecuritySnapshot, SuspiciousIpSummary } from "../shared/security";

export async function launchSecurityCheckAgent(options: {
  paseo: PluginPaseoApi;
  hostId: string;
  getWorkspaces?: () => readonly WorkspaceRef[];
  navigation?: {
    openAgent: (input: { agentId: string; serverId?: string; focusHost?: boolean }) => void;
  };
  toast?: ToastApi | null;
  snapshot: SecuritySnapshot | null;
  targetIp?: SuspiciousIpSummary;
}): Promise<void> {
  const { paseo, hostId, getWorkspaces, navigation, toast, snapshot, targetIp } = options;

  const list = await paseo.workspaces.list();
  const activeWs =
    list.entries.find((ws) => !ws.archivingAt && !ws.background) ??
    list.entries[0];

  let workspaceId = activeWs?.id;
  let cwd = activeWs?.workspaceDirectory ?? activeWs?.projectRootPath;

  if (!workspaceId && getWorkspaces) {
    const ref = getWorkspaces().find((w) => w.hostId === hostId) ?? getWorkspaces()[0];
    workspaceId = ref?.id;
  }

  if (!cwd) {
    cwd = "~";
  }

  let providerString = "codex";
  let modeId: string | undefined;
  let thinkingOptionId: string | undefined;

  try {
    const cfg = await paseo.config.get();
    const profiles = (cfg.config as {
      agentProfiles?: Array<{
        provider?: string;
        model?: string;
        modeId?: string;
        thinkingOptionId?: string;
      }>;
    }).agentProfiles;
    const preferred = profiles?.[0];
    if (preferred?.provider) {
      providerString = preferred.model
        ? `${preferred.provider}/${preferred.model}`
        : preferred.provider;
      modeId = preferred.modeId;
      thinkingOptionId = preferred.thinkingOptionId;
    }
  } catch {
    // Fallback to checking available providers below.
  }

  if (!providerString.includes("/")) {
    try {
      const avail = await paseo.providers.listAvailable();
      const first = avail.providers.find((p) => p.available);
      if (first) {
        providerString = first.provider;
      }
    } catch {
      // Keep default provider string.
    }
  }

  const prompt = targetIp
    ? [
        `Проведи быструю проверку безопасности по подозрительному IP ${targetIp.ip}.`,
        `Причины: ${targetIp.reasons.join("; ")}.`,
        `Запросов за 24ч: ${targetIp.hits24h}, уникальных путей: ${targetIp.distinctPaths24h}.`,
        `Примеры путей: ${targetIp.samplePaths.join(", ") || "нет"}.`,
        `User-Agent: ${targetIp.userAgent ?? "неизвестен"}.`,
        `Текущий статус блокировки в ip_blocklist: ${targetIp.blocked ? "заблокирован" : "не заблокирован"}.`,
        "Проверь активность этого IP в базе посещений/блокировок сайта (если настроена через SITE_SECURITY_DB_PATH), активные сокеты (ss -tn) и другие доступные логи, и скажи, стоит ли его блокировать или нужны дополнительные меры.",
      ].join("\n")
    : [
        "Проведи быструю проверку безопасности сайта и сервера на текущий момент.",
        snapshot && snapshot.suspiciousIps24h.length > 0
          ? `Топ подозрительных IP за 24ч:\n${snapshot.suspiciousIps24h
              .slice(0, 6)
              .map(
                (item) =>
                  `- ${item.ip} [${item.severity}]: ${item.hits24h} req, ${item.reasons.join(", ")} (blocked=${item.blocked})`,
              )
              .join("\n")}`
          : "Подозрительных IP в последнем снимке не отмечено, проверь свежие записи.",
        "Проверь site_visits, audit_log, auth_challenges, ip_blocklist в базе посещений/блокировок сайта (если настроена через SITE_SECURITY_DB_PATH), активные соединения (ss -tn) и состояние сервисов, и дай краткий отчёт.",
      ].join("\n\n");

  const title = targetIp ? `Security check: ${targetIp.ip}` : "Security check: Site & Server";

  const agent = await paseo.agents.create({
    config: {
      provider: providerString,
      ...(modeId ? { modeId } : {}),
      ...(thinkingOptionId ? { thinkingOptionId } : {}),
    },
    cwd,
    title,
    prompt,
  });

  toast?.show(
    targetIp ? `Запущена проверка IP ${targetIp.ip}` : "Запущен агент проверки безопасности",
    { variant: "info" },
  );

  navigation?.openAgent({
    agentId: agent.id,
    serverId: hostId,
    focusHost: true,
  });
}
