import type { PluginClientContext } from "@getpaseo/plugin/client";
import { isLimitError } from "./shared/limit-detection";
import { attachComposerPills } from "./client/composer-pills";
import { AutoContinueSettingsScreen } from "./client/settings-screen";
import { limitStore } from "./client/store";
import {
  LIMIT_ERROR_CARD_KIND,
  LimitErrorCard,
  LimitErrorCardDataSchema,
} from "./client/timeline-card";

export default function contribute(client: PluginClientContext) {
  const stopStore = limitStore.connect(client);
  const stopPills = attachComposerPills(client);

  const cleanups = [
    client.addTimelineRenderer({
      kind: LIMIT_ERROR_CARD_KIND,
      version: 1,
      schema: LimitErrorCardDataSchema,
      Component: LimitErrorCard,
    }),
    client.addTimelineTransformer({
      id: "limit-error-card",
      query: { itemType: "error" },
      transform: ({ item }) => {
        if (!isLimitError(item.message)) return undefined;
        return {
          items: [
            {
              type: "plugin",
              kind: LIMIT_ERROR_CARD_KIND,
              version: 1,
              data: { message: item.message },
            },
          ],
        };
      },
    }),
    client.addCommandCenterItem({
      id: "auto-continue-arm",
      title: "Автопродолжить чат после сброса лимита",
      icon: "Play",
      keywords: ["limit", "quota", "continue", "resume", "лимит", "продолжить", "авто"],
      context: "agent",
      onSelect: async ({ agent }) => {
        await limitStore.arm(agent.id);
      },
    }),
    client.addCommandCenterItem({
      id: "auto-continue-cancel",
      title: "Отменить автопродолжение после лимита",
      icon: "Square",
      keywords: ["limit", "cancel", "stop", "лимит", "отмена", "стоп"],
      context: "agent",
      onSelect: async ({ agent }) => {
        await limitStore.cancel(agent.id, false);
      },
    }),
    client.addSettingsScreen({
      id: "auto-continue-settings",
      title: "Auto-Continue",
      icon: "RefreshCw",
      Component: AutoContinueSettingsScreen,
    }),
  ];

  return () => {
    stopPills();
    stopStore();
    for (const cleanup of cleanups) cleanup();
  };
}
