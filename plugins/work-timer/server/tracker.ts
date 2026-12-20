import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  ACTIVITY_WINDOW_MS,
  type ActivityKind,
  type ClientCard,
  type Session,
  type WorkspaceSummary,
} from "../shared/contracts";

const DIR = join(homedir(), ".local/state/paseo-work-timer");
/** Written by ~/.local/bin/claude-cache-warmer: agentId -> ping time (ms). Those turns are not work. */
const KEEPALIVE_FILE = join(homedir(), ".local/state/claude-cache-warmer/last-ping.json");

function isKeepalive(agentId: string): boolean {
  try {
    const pings = JSON.parse(readFileSync(KEEPALIVE_FILE, "utf8")) as Record<string, number>;
    return Date.now() - (pings[agentId] ?? 0) < 3 * 60 * 1000;
  } catch {
    return false;
  }
}
const FILE = join(DIR, "state.json");
const TICK_MS = 5_000;
/** Gaps shorter than this between two sessions are merged into one. */
const MERGE_GAP_MS = 60_000;

interface Stored {
  version: 1;
  cards: Record<string, ClientCard>;
  /** Closed sessions per workspace, oldest first. */
  sessions: Record<string, Session[]>;
  /** Workspaces with the manual timer on, value = since when. */
  manual: Record<string, number>;
}

interface Live {
  start: number;
  end: number;
  kinds: Set<ActivityKind>;
}

export class Tracker {
  private data: Stored = { version: 1, cards: {}, sessions: {}, manual: {} };
  /** agentId -> workspaceId for agents whose turn is running. */
  private runningAgents = new Map<string, string>();
  /** workspaceId -> kind -> last ping time. */
  private pings = new Map<string, Map<ActivityKind, number>>();
  private live = new Map<string, Live>();
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private dirty = false;
  private lastSave = 0;

  async load() {
    try {
      const raw = JSON.parse(await readFile(FILE, "utf8")) as Partial<Stored>;
      this.data = {
        version: 1,
        cards: raw.cards ?? {},
        sessions: raw.sessions ?? {},
        manual: raw.manual ?? {},
      };
    } catch {
      // first run
    }
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  dispose() {
    if (this.timer) clearInterval(this.timer);
    for (const ws of [...this.live.keys()]) this.close(ws);
    void this.save(true);
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  agentStarted(agentId: string, workspaceId: string | null) {
    if (!workspaceId || isKeepalive(agentId)) return;
    this.runningAgents.set(agentId, workspaceId);
    this.tick();
  }

  agentStopped(agentId: string) {
    const ws = this.runningAgents.get(agentId);
    this.runningAgents.delete(agentId);
    if (ws) this.tick();
  }

  ping(workspaceId: string, kind: "typing" | "viewing") {
    let m = this.pings.get(workspaceId);
    if (!m) this.pings.set(workspaceId, (m = new Map()));
    m.set(kind, Date.now());
    this.tick();
  }

  setCard(workspaceId: string, card: ClientCard) {
    this.data.cards[workspaceId] = card;
    this.markDirty();
    this.emit();
  }

  setManual(workspaceId: string, on: boolean) {
    if (on) this.data.manual[workspaceId] = Date.now();
    else delete this.data.manual[workspaceId];
    this.markDirty();
    this.tick();
  }

  sessions(workspaceId: string): Session[] {
    const closed = this.data.sessions[workspaceId] ?? [];
    const cur = this.live.get(workspaceId);
    const all = cur ? [...closed, { start: cur.start, end: cur.end, kinds: [...cur.kinds] }] : closed;
    return all.slice(-50).reverse();
  }

  snapshot(): WorkspaceSummary[] {
    const ids = new Set([
      ...Object.keys(this.data.cards),
      ...Object.keys(this.data.sessions),
      ...this.live.keys(),
    ]);
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    const day0 = dayStart.getTime();
    return [...ids].map((workspaceId) => {
      let todayMs = 0;
      let totalMs = 0;
      for (const s of this.data.sessions[workspaceId] ?? []) {
        totalMs += s.end - s.start;
        if (s.end > day0) todayMs += s.end - Math.max(s.start, day0);
      }
      const cur = this.live.get(workspaceId);
      if (cur) {
        totalMs += cur.end - cur.start;
        todayMs += cur.end - Math.max(cur.start, day0);
      }
      return {
        workspaceId,
        running: Boolean(cur),
        sources: this.activeKinds(workspaceId, Date.now()),
        todayMs,
        totalMs,
        manual: workspaceId in this.data.manual,
        card: this.data.cards[workspaceId] ?? null,
      };
    });
  }

  private activeKinds(workspaceId: string, now: number): ActivityKind[] {
    const kinds: ActivityKind[] = [];
    if ([...this.runningAgents.values()].includes(workspaceId)) kinds.push("agent");
    if (workspaceId in this.data.manual) kinds.push("manual");
    for (const [kind, at] of this.pings.get(workspaceId) ?? []) {
      if (now - at < ACTIVITY_WINDOW_MS) kinds.push(kind);
    }
    return kinds;
  }

  private tick() {
    const now = Date.now();
    const candidates = new Set([
      ...this.runningAgents.values(),
      ...Object.keys(this.data.manual),
      ...this.pings.keys(),
      ...this.live.keys(),
    ]);
    let changed = false;
    for (const ws of candidates) {
      const kinds = this.activeKinds(ws, now);
      const cur = this.live.get(ws);
      if (kinds.length) {
        if (cur) {
          cur.end = now;
          kinds.forEach((k) => cur.kinds.add(k));
        } else {
          this.open(ws, now, kinds);
          changed = true;
        }
      } else if (cur) {
        this.close(ws);
        changed = true;
      }
    }
    if (this.live.size || changed) {
      this.markDirty();
      this.emit();
    }
    void this.save(false);
  }

  private open(ws: string, now: number, kinds: ActivityKind[]) {
    const closed = this.data.sessions[ws] ?? [];
    const last = closed[closed.length - 1];
    if (last && now - last.end < MERGE_GAP_MS) {
      closed.pop();
      this.live.set(ws, { start: last.start, end: now, kinds: new Set([...last.kinds, ...kinds]) });
    } else {
      this.live.set(ws, { start: now, end: now, kinds: new Set(kinds) });
    }
  }

  private close(ws: string) {
    const cur = this.live.get(ws);
    if (!cur) return;
    this.live.delete(ws);
    if (cur.end - cur.start < 5_000) return;
    (this.data.sessions[ws] ??= []).push({ start: cur.start, end: cur.end, kinds: [...cur.kinds] });
    this.markDirty();
  }

  private markDirty() {
    this.dirty = true;
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  private async save(force: boolean) {
    const now = Date.now();
    if (!this.dirty || (!force && now - this.lastSave < 30_000)) return;
    this.dirty = false;
    this.lastSave = now;
    // live sessions are persisted as closed-so-far so a crash loses at most 30 s
    const out: Stored = JSON.parse(JSON.stringify(this.data));
    for (const [ws, cur] of this.live) {
      (out.sessions[ws] ??= []).push({ start: cur.start, end: cur.end, kinds: [...cur.kinds] });
    }
    try {
      await mkdir(DIR, { recursive: true });
      await writeFile(FILE + ".tmp", JSON.stringify(out));
      await rename(FILE + ".tmp", FILE);
    } catch (error) {
      console.error("[work-timer] save failed:", error);
      this.dirty = true;
    }
  }
}
