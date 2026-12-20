import os from "node:os";
import path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { LiveBrowserManager } from "./server/browser-manager";
import { startHttpBridge } from "./server/http-bridge";
import { createLiveBrowserTools } from "./server/tools";
import {
  browserClickRpc,
  browserCloseRpc,
  browserHistoryRpc,
  browserKeyRpc,
  browserNavigateRpc,
  browserOpenRpc,
  browserScrollRpc,
  browserSettings,
  browserSwitchProfileRpc,
  browserTakeoverRpc,
  browserTypeRpc,
  getBrowserStateRpc,
  streamBrowserFrames,
  streamBrowserState,
} from "./shared/browser";

const CTL_PATH = path.join(os.homedir(), "plugins", "live-browser", "bin", "live-browser");

export default function contribute(server: PluginServerContext) {
  const manager = new LiveBrowserManager();
  const tools = createLiveBrowserTools(manager);

  const settings = server.registerSettings(browserSettings);
  void settings.read().then((state) => {
    if (state.status === "ready") {
      manager.updateConfig(state.values);
    }
  });
  const unsubSettings = settings.subscribe((state) => {
    if (state.status === "ready") {
      manager.updateConfig(state.values);
    }
  });

  const bridgePromise = startHttpBridge(manager).catch((err) => {
    console.error("Failed to start Live Browser HTTP bridge:", err);
    return null;
  });

  server.addHook("agent.open.before", async ({ request }) => {
    const bridge = await bridgePromise;
    const instructions = [
      "Live Browser is available in this Paseo session (visible to the user in the Paseo Live Browser panel).",
      "When you need to browse websites or log into accounts interactively with the user:",
      "- If live_browser_* tools are available, call them directly.",
      `- Otherwise run \`${CTL_PATH} <command>\` via shell:`,
      `  * ${CTL_PATH} open <url>`,
      `  * ${CTL_PATH} snapshot`,
      `  * ${CTL_PATH} click --ref <n>  (or --x <x> --y <y> / --selector <css>)`,
      `  * ${CTL_PATH} type --ref <n> --text "..." [--submit]`,
      `  * ${CTL_PATH} press Enter`,
      `  * ${CTL_PATH} scroll 500`,
      `  * ${CTL_PATH} takeover "Please sign in and click Return Control"`,
      `  * ${CTL_PATH} close`,
      "Never ask the user to paste passwords into chat; use `takeover` so they can sign in directly on the Live Browser screen.",
    ].join("\n");

    return {
      ...request,
      tools: [...request.tools, ...tools],
      env: {
        ...request.env,
        ...(bridge
          ? {
              PASEO_LIVE_BROWSER_URL: bridge.url,
              PASEO_LIVE_BROWSER_TOKEN: bridge.token,
            }
          : {}),
      },
      appendSystemPrompt: [...(request.appendSystemPrompt ?? []), instructions],
    };
  });

  server.handle(getBrowserStateRpc, async () => manager.getState());

  server.handle(browserOpenRpc, async (input) => {
    const owner = {
      ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
    };
    if (input.url) {
      return manager.openUrl(input.url, "user", owner);
    }
    await manager.ensureSession(owner);
    return manager.getState();
  });

  server.handle(browserNavigateRpc, async (input) => {
    return manager.openUrl(input.url, "user");
  });

  server.handle(browserSwitchProfileRpc, async ({ profile, ...owner }) => {
    return manager.switchProfile(profile, owner);
  });

  server.handle(browserHistoryRpc, async (input) => {
    return manager.historyAction(input.action);
  });

  server.handle(browserClickRpc, async (input) => {
    await manager.clickAt(input.x, input.y, "user", {
      button: input.button,
      clickCount: input.clickCount,
    });
    return { ok: true };
  });

  server.handle(browserTypeRpc, async (input) => {
    await manager.typeText(input.text, "user", { submit: input.submit });
    return { ok: true };
  });

  server.handle(browserKeyRpc, async (input) => {
    await manager.pressKey(input.key, "user");
    return { ok: true };
  });

  server.handle(browserScrollRpc, async (input) => {
    await manager.scroll(input.deltaX, input.deltaY, "user");
    return { ok: true };
  });

  server.handle(browserTakeoverRpc, async (input) => {
    return manager.setTakeover(input.takeover, undefined, input.note ?? null);
  });

  server.handle(browserCloseRpc, async () => {
    return manager.close();
  });

  server.handle(streamBrowserState, async (_input, context) => {
    await context.push(manager.getState());
    if (context.signal.aborted) return;

    await new Promise<void>((resolve) => {
      const unsubscribe = manager.subscribeState((nextState) => {
        if (!context.signal.aborted) {
          void context.push(nextState);
        }
      });
      context.signal.addEventListener(
        "abort",
        () => {
          unsubscribe();
          resolve();
        },
        { once: true },
      );
    });
  });

  server.handle(streamBrowserFrames, async (_input, context) => {
    const latest = manager.getLatestFrame();
    if (latest && !context.signal.aborted) {
      await context.push(latest);
    }
    if (context.signal.aborted) return;

    await new Promise<void>((resolve) => {
      const unsubscribe = manager.subscribeFrames((frame) => {
        if (!context.signal.aborted) {
          void context.push(frame);
        }
      });
      context.signal.addEventListener(
        "abort",
        () => {
          unsubscribe();
          resolve();
        },
        { once: true },
      );
    });
  });

  return async () => {
    unsubSettings();
    const bridge = await bridgePromise;
    await bridge?.close();
    await manager.close();
  };
}
