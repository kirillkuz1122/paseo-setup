import { useSyncExternalStore } from "react";
import type { ActivityKind, WorkspaceSummary } from "../shared/contracts";

interface Snapshot {
  workspaces: WorkspaceSummary[];
  /** Server clock at push time and our clock when it arrived, to tick running timers locally. */
  serverNow: number;
  receivedAt: number;
}

let current: Snapshot | null = null;
const listeners = new Set<() => void>();

export function publish(workspaces: WorkspaceSummary[], serverNow: number) {
  current = { workspaces, serverNow, receivedAt: Date.now() };
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useTimerSnapshot(): Snapshot | null {
  return useSyncExternalStore(subscribe, () => current, () => current);
}

export function summaryOf(snap: Snapshot | null, workspaceId: string): WorkspaceSummary | null {
  return snap?.workspaces.find((w) => w.workspaceId === workspaceId) ?? null;
}

/** Adds the time passed since the push for a running timer. */
export function liveMs(snap: Snapshot | null, ms: number, running: boolean): number {
  if (!snap || !running) return ms;
  return ms + Math.max(0, Date.now() - snap.receivedAt);
}

export function fmt(ms: number): string {
  const totalMin = Math.floor(ms / 60_000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} мин`;
  return `${h} ч ${String(m).padStart(2, "0")} мин`;
}

export function fmtShort(ms: number): string {
  const totalMin = Math.floor(ms / 60_000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h ? `${h}ч ${String(m).padStart(2, "0")}м` : `${m}м`;
}

export function money(n: number): string {
  return Math.round(n).toLocaleString("ru-RU").replace(/,/g, " ") + " ₽";
}

const KIND_LABEL: Record<ActivityKind, string> = {
  agent: "работает агент",
  typing: "пишешь промпт",
  viewing: "изучаешь",
  manual: "ручной таймер",
};

export function kindsLabel(kinds: readonly ActivityKind[]): string {
  return kinds.map((k) => KIND_LABEL[k]).join(", ");
}
