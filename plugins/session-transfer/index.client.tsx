import type { PluginClientContext } from "@getpaseo/plugin/client";
import { TransferComposerPill } from "./client/transfer-pill";
import { getTransferInfoRpc, transferSessionRpc } from "./shared/contracts";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addComposerPillItem({
      id: "session-transfer-pill",
      title: "Перенести сессию",
      Component: TransferComposerPill,
    }),
    client.addSlashCommand({
      name: "transfer",
      description: "Перенести текущую сессию в другой агент (Codex, Claude, Antigravity, DeepSeek)",
      argumentHint: "[codex|claude|antigravity|deepseek] [инструкция]",
      context: "agent",
      onSubmit: async ({ agent, workspace, workspaceLayout, rpc, args }) => {
        const info = await rpc(getTransferInfoRpc, { agentId: agent.id });
        const trimmed = args.trim();
        const [firstToken = "", ...rest] = trimmed ? trimmed.split(/\s+/) : [];
        const q = firstToken.toLowerCase();

        const match = q
          ? info.profiles.find(
              (p) =>
                p.provider.toLowerCase().includes(q) ||
                p.providerLabel.toLowerCase().includes(q) ||
                p.name.toLowerCase().includes(q) ||
                p.model.toLowerCase().includes(q),
            )
          : info.profiles.find((p) => p.provider !== info.provider) ?? info.profiles[0];

        const target = match ?? info.profiles.find((p) => p.provider !== info.provider) ?? info.profiles[0];
        if (!target) {
          throw new Error("Нет доступных целевых профилей для переноса");
        }
        const note = match ? rest.join(" ") : trimmed;
        const res = await rpc(transferSessionRpc, {
          agentId: agent.id,
          targetProfileId: target.id,
          mode: "smart",
          note,
          archiveOld: false,
          sendImmediately: true,
        });
        try {
          const currentTab = workspaceLayout.get().tabs.find((t) => t.params?.agentId === agent.id);
          workspaceLayout.open(
            { panelId: currentTab?.panelId || "paseo/agent", params: { agentId: res.newAgentId } },
            { placement: { type: "focused" }, intent: "reveal" },
          );
        } catch {
          // ignore if panel id not found
        }
        void workspace;
      },
    }),
  ];

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
