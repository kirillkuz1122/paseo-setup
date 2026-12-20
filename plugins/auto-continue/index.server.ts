import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { AutoContinueController } from "./server/controller";
import { LimitStateStore } from "./server/state-store";
import {
  armAutoContinueRpc,
  cancelAutoContinueRpc,
  continueNowRpc,
  limitStatesSub,
} from "./shared/contracts";
import { autoContinueSettings, DEFAULT_SETTINGS } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(autoContinueSettings);
  const store = new LimitStateStore();
  let latestPaseo: PaseoApi | null = null;
  let bootstrapped = false;

  const controller = new AutoContinueController(store, async () => {
    const state = await settings.read().catch(() => null);
    return state?.status === "ready" ? state.values : DEFAULT_SETTINGS;
  });

  const ensureBootstrapped = (paseo: PaseoApi) => {
    latestPaseo = paseo;
    if (bootstrapped) return;
    bootstrapped = true;
    void controller.bootstrap(paseo).catch((error: unknown) => {
      console.error("[auto-continue] bootstrap failed:", error);
    });
  };

  server.handle(limitStatesSub, (_input, context) => {
    ensureBootstrapped(context.paseo);
    const unsubscribe = controller.subscribe((states) => {
      if (!context.signal.aborted) {
        void context.push({ states });
      }
    });
    context.signal.addEventListener("abort", unsubscribe, { once: true });
  });

  server.handle(armAutoContinueRpc, async ({ agentId }, { paseo }) => {
    ensureBootstrapped(paseo);
    const state = await controller.arm(agentId, paseo);
    return { state };
  });

  server.handle(cancelAutoContinueRpc, async ({ agentId, dismiss }, { paseo }) => {
    ensureBootstrapped(paseo);
    const ok = await controller.cancel(agentId, dismiss === true);
    return { ok };
  });

  server.handle(continueNowRpc, async ({ agentId, keepAuto }, { paseo }) => {
    ensureBootstrapped(paseo);
    return controller.continueNow(agentId, keepAuto !== false, paseo);
  });

  const unhooks = [
    server.addHook("agent.turn.before", async ({ agent }, { paseo }) => {
      ensureBootstrapped(paseo);
      await controller.onTurnBefore(agent);
    }),
    server.addHook("agent.turn.after", async ({ agent, outcome }, { paseo }) => {
      ensureBootstrapped(paseo);
      await controller.onTurnAfter(agent, outcome, paseo);
    }),
    server.addHook("agent.close.after", async ({ agent }, { paseo }) => {
      ensureBootstrapped(paseo);
      await controller.onAgentGone(agent.id);
    }),
    server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
      ensureBootstrapped(paseo);
      await controller.onAgentGone(agent.id);
    }),
  ];

  // Also kick off bootstrap if a hook/sub arrives later; when latestPaseo is null we wait for first client/hook.
  void latestPaseo;

  return () => {
    for (const stop of unhooks) stop();
    controller.dispose();
  };
}
