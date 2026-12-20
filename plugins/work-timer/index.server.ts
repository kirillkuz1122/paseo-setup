import type { PluginServerContext } from "@getpaseo/plugin/server";
import { manualRpc, pingRpc, sessionsRpc, setCardRpc, snapshotSub } from "./shared/contracts";
import { Tracker } from "./server/tracker";

export default function contribute(server: PluginServerContext) {
  const tracker = new Tracker();
  const ready = tracker.load();

  server.handle(snapshotSub, async (_input, context) => {
    await ready;
    let last = "";
    const push = () => {
      if (context.signal.aborted) return;
      const workspaces = tracker.snapshot();
      const key = JSON.stringify(workspaces.map((w) => [w.workspaceId, w.running, w.sources, w.manual, w.card]));
      // running timers change every tick; idle state only when something changed
      if (key === last && !workspaces.some((w) => w.running)) return;
      last = key;
      void context.push({ workspaces, now: Date.now() });
    };
    push();
    const unsubscribe = tracker.subscribe(push);
    context.signal.addEventListener("abort", () => unsubscribe(), { once: true });
  });

  server.handle(pingRpc, async ({ workspaceId, kind }) => {
    await ready;
    tracker.ping(workspaceId, kind);
    return { ok: true };
  });

  server.handle(setCardRpc, async ({ workspaceId, card }) => {
    await ready;
    tracker.setCard(workspaceId, card);
    return { ok: true };
  });

  server.handle(manualRpc, async ({ workspaceId, on }) => {
    await ready;
    tracker.setManual(workspaceId, on);
    return { ok: true };
  });

  server.handle(sessionsRpc, async ({ workspaceId }) => {
    await ready;
    return { sessions: tracker.sessions(workspaceId) };
  });

  const unhooks = [
    server.addHook("agent.turn.before", async ({ agent }) => {
      await ready;
      if (!agent.background || agent.workspaceId) tracker.agentStarted(agent.id, agent.workspaceId);
    }),
    server.addHook("agent.turn.after", async ({ agent }) => {
      await ready;
      tracker.agentStopped(agent.id);
    }),
    server.addHook("agent.close.after", async ({ agent }) => {
      await ready;
      tracker.agentStopped(agent.id);
    }),
  ];

  return () => {
    for (const stop of unhooks) stop();
    tracker.dispose();
  };
}
