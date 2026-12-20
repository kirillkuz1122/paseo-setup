import type {
  PluginButtonRegistration,
  PluginClientContext,
} from "@getpaseo/plugin/client";
import {
  LiveBrowserAgentPanel,
  LiveBrowserScreen,
  LiveBrowserSettingsScreen,
  LiveBrowserWorkspacePanel,
} from "./client/browser-panel";
import { type BrowserState, streamBrowserState } from "./shared/browser";

export default function contribute(client: PluginClientContext) {
  let disposed = false;
  let lastSessionId: string | null = null;
  let lastTakeoverReason: string | null = null;
  const headerButtons = new Map<string, PluginButtonRegistration<string>>();
  const composerPills = new Map<string, PluginButtonRegistration<string>>();

  client.addAgentPanel({
    id: "live-browser",
    title: "Live Browser",
    icon: "Globe",
    Component: LiveBrowserAgentPanel,
  });

  client.addWorkspacePanel({
    id: "live-browser-workspace",
    title: "Live Browser",
    icon: "Globe",
    Component: LiveBrowserWorkspacePanel,
  });

  client.addScreen({
    id: "live-browser",
    title: "Live Browser",
    Component: LiveBrowserScreen,
  });

  client.addSettingsScreen({
    id: "live-browser-settings",
    title: "Live Browser",
    icon: "Globe",
    Component: LiveBrowserSettingsScreen,
  });

  client.addCommandCenterItem({
    id: "open-live-browser",
    title: "Live Browser: Open",
    icon: "Globe",
    keywords: ["browser", "chrome", "login", "web", "takeover"],
    context: "global",
    onSelect: ({ openScreen }) => {
      openScreen({ screenId: "live-browser" });
    },
  });

  const clearDynamicButtons = () => {
    for (const reg of headerButtons.values()) {
      reg.remove();
    }
    headerButtons.clear();
    for (const reg of composerPills.values()) {
      reg.remove();
    }
    composerPills.clear();
  };

  const openForState = (state: BrowserState) => {
    if (state.workspaceId) {
      const panelId = state.agentId ? "live-browser" : "live-browser-workspace";
      const options = {
        workspaceId: state.workspaceId,
        ...(state.agentId ? { agentId: state.agentId } : {}),
      };
      try {
        client.openPanel(panelId, options);
      } catch {
        setTimeout(() => {
          if (disposed) return;
          try {
            client.openPanel(panelId, options);
          } catch {
            client.openScreen({ screenId: "live-browser" });
          }
        }, 400);
      }
    } else {
      client.openScreen({ screenId: "live-browser" });
    }
  };

  const syncUiForState = (state: BrowserState) => {
    if (disposed) return;

    if (!state.active) {
      lastSessionId = null;
      lastTakeoverReason = null;
      clearDynamicButtons();
      return;
    }

    const buttonTitle = state.takeoverReason
      ? "Нужен вход"
      : state.takeover
        ? "Вы управляете"
        : "Browser";
    const buttonIcon = state.takeoverReason ? "ShieldAlert" : "Globe";

    if (state.workspaceId) {
      const existingHeader = headerButtons.get(state.workspaceId);
      if (existingHeader) {
        existingHeader.update({
          title: buttonTitle,
          label: buttonTitle,
          icon: buttonIcon,
          visible: true,
        });
      } else {
        for (const [id, reg] of headerButtons.entries()) {
          if (id !== state.workspaceId) {
            reg.remove();
            headerButtons.delete(id);
          }
        }
        const reg = client.addHeaderButton({
          id: "live-browser-header",
          workspaceId: state.workspaceId,
          button: {
            title: buttonTitle,
            label: buttonTitle,
            icon: buttonIcon,
            visible: true,
            behavior: {
              kind: "action",
              onPress: () => openForState(state),
            },
          },
        });
        headerButtons.set(state.workspaceId, reg);
      }

      if (state.agentId) {
        const pillKey = `${state.workspaceId}:${state.agentId}`;
        const existingPill = composerPills.get(pillKey);
        if (existingPill) {
          existingPill.update({
            title: buttonTitle,
            label: buttonTitle,
            icon: buttonIcon,
            visible: true,
          });
        } else {
          for (const [key, reg] of composerPills.entries()) {
            if (key !== pillKey) {
              reg.remove();
              composerPills.delete(key);
            }
          }
          const reg = client.addComposerPill({
            id: "live-browser-pill",
            workspaceId: state.workspaceId,
            agentId: state.agentId,
            button: {
              title: buttonTitle,
              label: buttonTitle,
              icon: buttonIcon,
              visible: true,
              behavior: {
                kind: "action",
                onPress: () => openForState(state),
              },
            },
          });
          composerPills.set(pillKey, reg);
        }
      }
    }

    const isNewSession = state.sessionId !== null && state.sessionId !== lastSessionId;
    const isNewTakeoverPrompt =
      state.takeoverReason !== null && state.takeoverReason !== lastTakeoverReason;

    lastSessionId = state.sessionId;
    lastTakeoverReason = state.takeoverReason;

    if (isNewSession || isNewTakeoverPrompt) {
      openForState(state);
    }
  };

  const stateSub = client.subscribe(streamBrowserState, {}, syncUiForState);

  return () => {
    disposed = true;
    stateSub();
    clearDynamicButtons();
  };
}
