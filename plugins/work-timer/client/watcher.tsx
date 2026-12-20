import { useAgent, useAgents, useComposers, useRpc, type AgentRef } from "@getpaseo/plugin/client";
import { useEffect, useRef } from "react";
import { pingRpc } from "../shared/contracts";

const PING_EVERY_MS = 20_000;
const ACTIVITY_THROTTLE_MS = 10_000;

type Doc = {
  addEventListener(type: string, fn: () => void, opts?: unknown): void;
  removeEventListener(type: string, fn: () => void, opts?: unknown): void;
  visibilityState?: string;
  hasFocus?: () => boolean;
};

const lastPing = new Map<string, number>();
/** Workspace of the agent whose composer is on screen right now. */
let focusedWorkspace: string | null = null;

function shouldSend(workspaceId: string, kind: string): boolean {
  const key = `${workspaceId}:${kind}`;
  const now = Date.now();
  if (now - (lastPing.get(key) ?? 0) < PING_EVERY_MS) return false;
  lastPing.set(key, now);
  return true;
}

/** One per agent: reports typing in its composer and whether it is the focused one. */
function AgentWatcher({ agentRef }: { agentRef: AgentRef }) {
  const ping = useRpc(pingRpc);
  const agent = useAgent(agentRef);
  const mine = useComposers({ agentId: agentRef.id })[0] ?? null;
  const focused = useComposers({ focused: true })[0] ?? null;
  const prev = useRef<string | null>(null);
  const workspaceId = agent?.workspaceId ?? null;
  const prompt = mine?.prompt ?? null;

  useEffect(() => {
    if (prompt === null || !workspaceId) return;
    const before = prev.current;
    prev.current = prompt;
    if (before !== null && before !== prompt && prompt.trim() && shouldSend(workspaceId, "typing")) {
      void ping({ workspaceId, kind: "typing" }).catch(() => undefined);
    }
  }, [prompt, workspaceId, ping]);

  const isFocused = Boolean(mine && focused && mine === focused);
  useEffect(() => {
    if (isFocused && workspaceId) focusedWorkspace = workspaceId;
  }, [isFocused, workspaceId]);

  return null;
}

const LIVE_AGENTS = { where: (a: { status: string; background: boolean }) => a.status !== "closed" && !a.background };

/** Mounted once (sidebar footer item). */
export function ActivityWatcher() {
  const ping = useRpc(pingRpc);
  const agents = useAgents(LIVE_AGENTS);

  useEffect(() => {
    const doc = (globalThis as { document?: Doc }).document;
    if (!doc) return;
    let last = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - last < ACTIVITY_THROTTLE_MS) return;
      if (doc.visibilityState === "hidden" || (doc.hasFocus && !doc.hasFocus())) return;
      last = now;
      const ws = focusedWorkspace;
      if (ws && shouldSend(ws, "viewing")) void ping({ workspaceId: ws, kind: "viewing" }).catch(() => undefined);
    };
    const events = ["keydown", "pointerdown", "wheel", "mousemove", "touchstart"];
    for (const e of events) doc.addEventListener(e, onActivity, { passive: true, capture: true });
    return () => {
      for (const e of events) doc.removeEventListener(e, onActivity, { capture: true });
    };
  }, [ping]);

  return (
    <>
      {agents.map((ref) => (
        <AgentWatcher key={ref.id} agentRef={ref} />
      ))}
    </>
  );
}
