import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  armAutoContinueRpc,
  cancelAutoContinueRpc,
  continueNowRpc,
  limitStatesSub,
  type AgentLimitState,
} from "../shared/contracts";

export interface LimitClientActions {
  arm(agentId: string): Promise<AgentLimitState | null>;
  cancel(agentId: string, dismiss?: boolean): Promise<boolean>;
  continueNow(agentId: string, keepAuto?: boolean): Promise<{ ok: boolean; message?: string }>;
}

class LimitStateClientStore implements LimitClientActions {
  private states: readonly AgentLimitState[] = [];
  private byAgent = new Map<string, AgentLimitState>();
  private readonly listeners = new Set<() => void>();
  private stopSub: (() => void) | null = null;
  private client: PluginClientContext | null = null;

  connect(client: PluginClientContext): () => void {
    this.client = client;
    const unsub = client.subscribe(limitStatesSub, {}, ({ states }) => {
      this.setStates(states);
    });
    this.stopSub = unsub;
    return () => {
      unsub();
      this.stopSub = null;
      this.client = null;
      this.setStates([]);
    };
  }

  getStates = (): readonly AgentLimitState[] => this.states;

  getForAgent(agentId: string): AgentLimitState | null {
    return this.byAgent.get(agentId) ?? null;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  async arm(agentId: string): Promise<AgentLimitState | null> {
    if (!this.client) return null;
    const res = await this.client.rpc(armAutoContinueRpc, { agentId });
    return res.state;
  }

  async cancel(agentId: string, dismiss = false): Promise<boolean> {
    if (!this.client) return false;
    const res = await this.client.rpc(cancelAutoContinueRpc, { agentId, dismiss });
    return res.ok;
  }

  async continueNow(
    agentId: string,
    keepAuto = true,
  ): Promise<{ ok: boolean; message?: string }> {
    if (!this.client) return { ok: false, message: "Плагин не подключён" };
    return this.client.rpc(continueNowRpc, { agentId, keepAuto });
  }

  private setStates(next: readonly AgentLimitState[]): void {
    this.states = next;
    const nextMap = new Map<string, AgentLimitState>();
    for (const entry of next) {
      nextMap.set(entry.agentId, entry);
    }
    this.byAgent = nextMap;
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const limitStore = new LimitStateClientStore();

export function useLimitStates(): readonly AgentLimitState[] {
  return useSyncExternalStore(limitStore.subscribe, limitStore.getStates, limitStore.getStates);
}

export function useAgentLimitState(agentId: string): AgentLimitState | null {
  const states = useLimitStates();
  return states.find((entry) => entry.agentId === agentId) ?? null;
}

export function useLiveClock(enabled: boolean, targetIso: string | null): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNowMs(Date.now());
    const targetMs = targetIso ? Date.parse(targetIso) : Number.NaN;
    const intervalMs =
      Number.isFinite(targetMs) && targetMs - Date.now() < 5 * 60_000 ? 1_000 : 15_000;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);
    return () => clearInterval(timer);
  }, [enabled, targetIso]);
  return nowMs;
}
