import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import type { PluginHookAgent, PluginTurnOutcome } from "@getpaseo/plugin/server";
import type { AgentLimitState } from "../shared/contracts";
import { isLimitError } from "../shared/limit-detection";
import { DEFAULT_SETTINGS, type AutoContinueSettings } from "../shared/settings";
import { parseResetTimeFromError, resolveResetFromUsageApi } from "./reset-time";
import { LimitStateStore } from "./state-store";

const MAX_TIMER_SLICE_MS = 60_000;
const MIN_RETRY_DELAY_MS = 15_000;
const SENDING_WATCHDOG_MS = 30_000;

type Listener = (states: AgentLimitState[]) => void;

export class AutoContinueController {
  private readonly states = new Map<string, AgentLimitState>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly watchdogs = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly locks = new Map<string, Promise<void>>();
  private readonly listeners = new Set<Listener>();
  private disposed = false;

  constructor(
    private readonly store: LimitStateStore,
    private readonly readSettings: () => Promise<AutoContinueSettings>,
  ) {}

  snapshot(): AgentLimitState[] {
    return Array.from(this.states.values()).sort((a, b) =>
      b.errorAt.localeCompare(a.errorAt),
    );
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  async bootstrap(paseo: PaseoApi): Promise<void> {
    const [persisted, liveAgents, settings] = await Promise.all([
      this.store.load(),
      this.listAllAgents(paseo),
      this.safeReadSettings(),
    ]);
    if (this.disposed) return;

    const liveById = new Map<string, PaseoAgent>();
    for (const agent of liveAgents) {
      liveById.set(agent.id, agent);
    }

    const nowMs = Date.now();

    for (const saved of persisted) {
      const live = liveById.get(saved.agentId);
      if (!live || live.archivedAt || live.status === "closed" || live.background) {
        continue;
      }

      if (live.status === "running" || live.status === "initializing") {
        if (saved.autoContinue) {
          this.states.set(saved.agentId, {
            ...saved,
            workspaceId: live.workspaceId ?? saved.workspaceId,
            agentTitle: live.title ?? saved.agentTitle,
            phase: "running_auto",
          });
        }
        continue;
      }

      if (!this.isAgentStillInLimitState(live)) {
        // Completed or cleared while plugin was offline.
        continue;
      }

      const restored: AgentLimitState = {
        ...saved,
        workspaceId: live.workspaceId ?? saved.workspaceId,
        agentTitle: live.title ?? saved.agentTitle,
        maxAttempts: settings.maxAttempts,
        phase: saved.autoContinue ? "waiting_for_reset" : "limit_hit",
      };

      if (restored.autoContinue) {
        const nextMs = restored.nextAttemptAt ? Date.parse(restored.nextAttemptAt) : nowMs;
        const targetMs = Number.isFinite(nextMs) ? Math.max(nextMs, nowMs + 1_000) : nowMs + 5_000;
        restored.nextAttemptAt = new Date(targetMs).toISOString();
        this.states.set(restored.agentId, restored);
        this.scheduleAgentTimer(restored.agentId, targetMs, paseo);
      } else {
        this.states.set(restored.agentId, restored);
      }
    }

    for (const live of liveAgents) {
      if (live.archivedAt || live.status === "closed" || live.background) continue;
      if (this.states.has(live.id)) continue;
      if (!this.isAgentStillInLimitState(live)) continue;

      const errorMessage = live.lastError ?? "";
      const errorAtMs = Date.parse(live.updatedAt || live.createdAt) || nowMs;
      let resolved = parseResetTimeFromError(errorMessage, errorAtMs);
      if (!resolved) {
        resolved = await resolveResetFromUsageApi(paseo, live.provider, nowMs);
      }
      if (this.disposed) return;

      this.states.set(live.id, {
        agentId: live.id,
        workspaceId: live.workspaceId ?? null,
        provider: live.provider,
        agentTitle: live.title ?? null,
        phase: "limit_hit",
        autoContinue: false,
        errorMessage,
        errorAt: new Date(errorAtMs).toISOString(),
        resetsAt: resolved ? new Date(resolved.resetsAtMs).toISOString() : null,
        resetsSource: resolved?.source ?? "unknown",
        nextAttemptAt: null,
        attemptCount: 0,
        maxAttempts: settings.maxAttempts,
        lastActionError: null,
      });
    }

    await this.commit();
  }

  async onTurnBefore(agent: PluginHookAgent): Promise<void> {
    if (this.disposed || agent.background) return;
    await this.withAgentLock(agent.id, async () => {
      const current = this.states.get(agent.id);
      if (!current) return;

      this.clearWatchdog(agent.id);
      if (current.phase === "sending_auto") {
        this.states.set(agent.id, {
          ...current,
          workspaceId: agent.workspaceId ?? current.workspaceId,
          agentTitle: agent.title ?? current.agentTitle,
          phase: "running_auto",
          lastActionError: null,
        });
        await this.commit();
        return;
      }

      // User manually started a turn; cancel any scheduled wait/button.
      this.clearTimer(agent.id);
      this.states.delete(agent.id);
      await this.commit();
    });
  }

  async onTurnAfter(
    agent: PluginHookAgent,
    outcome: PluginTurnOutcome,
    paseo: PaseoApi,
  ): Promise<void> {
    if (this.disposed || agent.background) return;
    await this.withAgentLock(agent.id, async () => {
      this.clearWatchdog(agent.id);
      const current = this.states.get(agent.id);

      if (outcome.kind === "completed" || outcome.kind === "canceled") {
        if (current) {
          this.clearTimer(agent.id);
          this.states.delete(agent.id);
          await this.commit();
        }
        return;
      }

      let errorMessage = outcome.error.message.trim();
      if (!isLimitError(errorMessage)) {
        const tailError = await this.readLatestTurnErrorFromTimeline(paseo, agent.id);
        if (tailError) errorMessage = tailError;
      }

      if (!isLimitError(errorMessage)) {
        if (current) {
          this.clearTimer(agent.id);
          this.states.delete(agent.id);
          await this.commit();
        }
        return;
      }

      const nowMs = Date.now();
      const settings = await this.safeReadSettings();
      let resolved = parseResetTimeFromError(errorMessage, nowMs);
      if (!resolved) {
        resolved = await resolveResetFromUsageApi(paseo, agent.provider, nowMs);
      }

      const wasAuto =
        current?.autoContinue === true &&
        (current.phase === "running_auto" || current.phase === "sending_auto");

      if (wasAuto && current) {
        if (current.attemptCount >= settings.maxAttempts) {
          this.clearTimer(agent.id);
          this.states.set(agent.id, {
            ...current,
            workspaceId: agent.workspaceId ?? current.workspaceId,
            agentTitle: agent.title ?? current.agentTitle,
            phase: "limit_hit",
            autoContinue: false,
            errorMessage,
            errorAt: new Date(nowMs).toISOString(),
            resetsAt: resolved ? new Date(resolved.resetsAtMs).toISOString() : null,
            resetsSource: resolved?.source ?? "unknown",
            nextAttemptAt: null,
            maxAttempts: settings.maxAttempts,
            lastActionError: `Достигнут лимит попыток (${settings.maxAttempts})`,
          });
          await this.commit();
          return;
        }

        const schedule = this.computeNextAttempt(
          nowMs,
          resolved?.resetsAtMs ?? null,
          resolved?.source ?? null,
          current.attemptCount,
          settings,
          true,
        );

        this.states.set(agent.id, {
          ...current,
          workspaceId: agent.workspaceId ?? current.workspaceId,
          agentTitle: agent.title ?? current.agentTitle,
          phase: "waiting_for_reset",
          autoContinue: true,
          errorMessage,
          errorAt: new Date(nowMs).toISOString(),
          resetsAt: schedule.resetsAtIso,
          resetsSource: schedule.source,
          nextAttemptAt: new Date(schedule.nextAttemptMs).toISOString(),
          maxAttempts: settings.maxAttempts,
          lastActionError: null,
        });
        this.scheduleAgentTimer(agent.id, schedule.nextAttemptMs, paseo);
        await this.commit();
        return;
      }

      this.clearTimer(agent.id);
      this.states.set(agent.id, {
        agentId: agent.id,
        workspaceId: agent.workspaceId ?? null,
        provider: agent.provider,
        agentTitle: agent.title ?? null,
        phase: "limit_hit",
        autoContinue: false,
        errorMessage,
        errorAt: new Date(nowMs).toISOString(),
        resetsAt: resolved ? new Date(resolved.resetsAtMs).toISOString() : null,
        resetsSource: resolved?.source ?? "unknown",
        nextAttemptAt: null,
        attemptCount: 0,
        maxAttempts: settings.maxAttempts,
        lastActionError: null,
      });
      await this.commit();
    });
  }

  async onAgentGone(agentId: string): Promise<void> {
    await this.withAgentLock(agentId, async () => {
      this.clearTimer(agentId);
      this.clearWatchdog(agentId);
      if (this.states.delete(agentId)) {
        await this.commit();
      }
    });
  }

  async arm(agentId: string, paseo: PaseoApi): Promise<AgentLimitState | null> {
    return this.withAgentLock(agentId, async () => {
      const refreshed = await paseo.agents.ref(agentId).refresh().catch(() => null);
      const live = refreshed?.agent ?? null;
      if (!live || live.archivedAt || live.status === "closed") {
        this.clearTimer(agentId);
        this.states.delete(agentId);
        await this.commit();
        return null;
      }

      if (live.status === "running" || live.status === "initializing") {
        const existing = this.states.get(agentId);
        if (existing) {
          const next: AgentLimitState = { ...existing, autoContinue: true, phase: "running_auto" };
          this.states.set(agentId, next);
          await this.commit();
          return next;
        }
        return null;
      }

      if (!this.isAgentStillInLimitState(live)) {
        this.clearTimer(agentId);
        this.states.delete(agentId);
        await this.commit();
        return null;
      }

      const settings = await this.safeReadSettings();
      const nowMs = Date.now();
      const existing = this.states.get(agentId);
      const errorMessage = live.lastError ?? existing?.errorMessage ?? "";
      let resetsAtMs = existing?.resetsAt ? Date.parse(existing.resetsAt) : null;
      let resetsSource = existing?.resetsSource ?? "unknown";

      if (resetsAtMs === null || !Number.isFinite(resetsAtMs)) {
        const fromText = parseResetTimeFromError(errorMessage, nowMs);
        if (fromText) {
          resetsAtMs = fromText.resetsAtMs;
          resetsSource = fromText.source;
        } else {
          const fromUsage = await resolveResetFromUsageApi(paseo, live.provider, nowMs);
          if (fromUsage) {
            resetsAtMs = fromUsage.resetsAtMs;
            resetsSource = fromUsage.source;
          }
        }
      }

      const bufferMs = settings.bufferSeconds * 1_000;
      const baseState: AgentLimitState = {
        agentId,
        workspaceId: live.workspaceId ?? existing?.workspaceId ?? null,
        provider: live.provider,
        agentTitle: live.title ?? existing?.agentTitle ?? null,
        phase: "waiting_for_reset",
        autoContinue: true,
        errorMessage,
        errorAt: existing?.errorAt ?? new Date(nowMs).toISOString(),
        resetsAt: resetsAtMs !== null ? new Date(resetsAtMs).toISOString() : null,
        resetsSource,
        nextAttemptAt: null,
        attemptCount: 0,
        maxAttempts: settings.maxAttempts,
        lastActionError: null,
      };
      this.states.set(agentId, baseState);

      if (resetsAtMs !== null && resetsAtMs + bufferMs <= nowMs) {
        // Reset time already passed: continue immediately!
        await this.dispatchContinuationLocked(agentId, paseo, settings, true);
        return this.states.get(agentId) ?? null;
      }

      const schedule = this.computeNextAttempt(
        nowMs,
        resetsAtMs,
        resetsSource === "error_text" || resetsSource === "usage_api" ? resetsSource : null,
        0,
        settings,
        false,
      );
      const armed: AgentLimitState = {
        ...baseState,
        resetsAt: schedule.resetsAtIso,
        resetsSource: schedule.source,
        nextAttemptAt: new Date(schedule.nextAttemptMs).toISOString(),
      };
      this.states.set(agentId, armed);
      this.scheduleAgentTimer(agentId, schedule.nextAttemptMs, paseo);
      await this.commit();
      return armed;
    });
  }

  async cancel(agentId: string, dismiss = false): Promise<boolean> {
    return this.withAgentLock(agentId, async () => {
      this.clearTimer(agentId);
      this.clearWatchdog(agentId);
      const current = this.states.get(agentId);
      if (!current) return false;

      if (dismiss || current.phase === "running_auto" || current.phase === "sending_auto") {
        this.states.delete(agentId);
      } else {
        this.states.set(agentId, {
          ...current,
          phase: "limit_hit",
          autoContinue: false,
          nextAttemptAt: null,
          lastActionError: null,
        });
      }
      await this.commit();
      return true;
    });
  }

  async continueNow(
    agentId: string,
    keepAuto: boolean,
    paseo: PaseoApi,
  ): Promise<{ ok: boolean; message?: string }> {
    return this.withAgentLock(agentId, async () => {
      const settings = await this.safeReadSettings();
      return this.dispatchContinuationLocked(agentId, paseo, settings, keepAuto);
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const timer of this.watchdogs.values()) clearTimeout(timer);
    this.watchdogs.clear();
    this.listeners.clear();
  }

  private async dispatchContinuationLocked(
    agentId: string,
    paseo: PaseoApi,
    settings: AutoContinueSettings,
    keepAuto: boolean,
  ): Promise<{ ok: boolean; message?: string }> {
    this.clearTimer(agentId);
    this.clearWatchdog(agentId);

    const refreshed = await paseo.agents.ref(agentId).refresh().catch(() => null);
    const live = refreshed?.agent ?? null;
    if (!live || live.archivedAt || live.status === "closed") {
      this.states.delete(agentId);
      await this.commit();
      return { ok: false, message: "Чат закрыт или архивирован" };
    }

    if (live.status === "running" || live.status === "initializing") {
      const existing = this.states.get(agentId);
      if (existing) {
        this.states.set(agentId, {
          ...existing,
          autoContinue: keepAuto,
          phase: "running_auto",
        });
        await this.commit();
      }
      return { ok: false, message: "Агент уже выполняет шаг" };
    }

    if (!this.isAgentStillInLimitState(live)) {
      // Important guard: never continue an agent that already finished!
      this.states.delete(agentId);
      await this.commit();
      return { ok: false, message: "Агент уже завершил выполнение" };
    }

    const current = this.states.get(agentId);
    const nextAttemptCount = (current?.attemptCount ?? 0) + 1;
    const sendingState: AgentLimitState = {
      agentId,
      workspaceId: live.workspaceId ?? current?.workspaceId ?? null,
      provider: live.provider,
      agentTitle: live.title ?? current?.agentTitle ?? null,
      phase: "sending_auto",
      autoContinue: keepAuto,
      errorMessage: live.lastError ?? current?.errorMessage ?? "",
      errorAt: current?.errorAt ?? new Date().toISOString(),
      resetsAt: current?.resetsAt ?? null,
      resetsSource: current?.resetsSource ?? "unknown",
      nextAttemptAt: null,
      attemptCount: nextAttemptCount,
      maxAttempts: settings.maxAttempts,
      lastActionError: null,
    };
    this.states.set(agentId, sendingState);
    await this.commit();

    try {
      await paseo.agents.ref(agentId).send(settings.continuePrompt);
      this.armSendingWatchdog(agentId, paseo);
      return { ok: true };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const nowMs = Date.now();
      if (isLimitError(msg) && keepAuto && nextAttemptCount < settings.maxAttempts) {
        const parsed = parseResetTimeFromError(msg, nowMs);
        const schedule = this.computeNextAttempt(
          nowMs,
          parsed?.resetsAtMs ?? null,
          parsed?.source ?? null,
          nextAttemptCount,
          settings,
          true,
        );
        this.states.set(agentId, {
          ...sendingState,
          phase: "waiting_for_reset",
          errorMessage: msg,
          resetsAt: schedule.resetsAtIso,
          resetsSource: schedule.source,
          nextAttemptAt: new Date(schedule.nextAttemptMs).toISOString(),
        });
        this.scheduleAgentTimer(agentId, schedule.nextAttemptMs, paseo);
        await this.commit();
        return { ok: false, message: msg };
      }

      this.states.set(agentId, {
        ...sendingState,
        phase: "limit_hit",
        autoContinue: false,
        lastActionError: msg,
      });
      await this.commit();
      return { ok: false, message: msg };
    }
  }

  private scheduleAgentTimer(agentId: string, targetMs: number, paseo: PaseoApi): void {
    this.clearTimer(agentId);
    if (this.disposed) return;

    const remaining = targetMs - Date.now();
    if (remaining <= 0) {
      const timer = setTimeout(() => {
        this.timers.delete(agentId);
        void this.onTimerReached(agentId, targetMs, paseo);
      }, 250);
      this.timers.set(agentId, timer);
      return;
    }

    const slice = Math.min(remaining, MAX_TIMER_SLICE_MS);
    const timer = setTimeout(() => {
      this.timers.delete(agentId);
      if (this.disposed) return;
      const current = this.states.get(agentId);
      if (!current || !current.autoContinue || current.phase !== "waiting_for_reset") return;
      if (Date.now() < targetMs) {
        this.scheduleAgentTimer(agentId, targetMs, paseo);
      } else {
        void this.onTimerReached(agentId, targetMs, paseo);
      }
    }, slice);
    this.timers.set(agentId, timer);
  }

  private async onTimerReached(
    agentId: string,
    targetMs: number,
    paseo: PaseoApi,
  ): Promise<void> {
    if (this.disposed) return;
    await this.withAgentLock(agentId, async () => {
      const current = this.states.get(agentId);
      if (!current || !current.autoContinue || current.phase !== "waiting_for_reset") return;
      const scheduledMs = current.nextAttemptAt ? Date.parse(current.nextAttemptAt) : targetMs;
      if (Number.isFinite(scheduledMs) && Date.now() < scheduledMs - 1_000) {
        this.scheduleAgentTimer(agentId, scheduledMs, paseo);
        return;
      }
      const settings = await this.safeReadSettings();
      await this.dispatchContinuationLocked(agentId, paseo, settings, true);
    });
  }

  private armSendingWatchdog(agentId: string, paseo: PaseoApi): void {
    this.clearWatchdog(agentId);
    const timer = setTimeout(() => {
      this.watchdogs.delete(agentId);
      if (this.disposed) return;
      void this.withAgentLock(agentId, async () => {
        const current = this.states.get(agentId);
        if (!current || current.phase !== "sending_auto") return;
        const refreshed = await paseo.agents.ref(agentId).refresh().catch(() => null);
        const live = refreshed?.agent ?? null;
        if (!live || live.archivedAt || live.status === "closed") {
          this.states.delete(agentId);
          await this.commit();
          return;
        }
        if (live.status === "running" || live.status === "initializing") {
          this.states.set(agentId, { ...current, phase: "running_auto" });
          await this.commit();
          return;
        }
        if (!this.isAgentStillInLimitState(live)) {
          this.states.delete(agentId);
          await this.commit();
        }
      });
    }, SENDING_WATCHDOG_MS);
    this.watchdogs.set(agentId, timer);
  }

  private computeNextAttempt(
    nowMs: number,
    resetsAtMs: number | null,
    source: "error_text" | "usage_api" | null,
    attemptCount: number,
    settings: AutoContinueSettings,
    isRetryAfterLimit: boolean,
  ): {
    nextAttemptMs: number;
    resetsAtIso: string | null;
    source: AgentLimitState["resetsSource"];
  } {
    const bufferMs = settings.bufferSeconds * 1_000;
    if (resetsAtMs !== null && Number.isFinite(resetsAtMs)) {
      const target = resetsAtMs + bufferMs;
      if (target > nowMs + 5_000) {
        return {
          nextAttemptMs: target,
          resetsAtIso: new Date(resetsAtMs).toISOString(),
          source: source ?? "error_text",
        };
      }
      if (isRetryAfterLimit) {
        const cooldown = Math.min(
          Math.max(MIN_RETRY_DELAY_MS, 30_000 * Math.max(1, attemptCount)),
          settings.fallbackRetryMinutes * 60_000,
        );
        return {
          nextAttemptMs: nowMs + cooldown,
          resetsAtIso: new Date(nowMs + cooldown).toISOString(),
          source: "backoff",
        };
      }
    }

    const exponent = isRetryAfterLimit ? Math.max(0, attemptCount - 1) : 0;
    const backoffMs = Math.min(
      settings.fallbackRetryMinutes * 60_000 * Math.pow(2, exponent),
      60 * 60_000,
    );
    const nextAttemptMs = nowMs + Math.max(MIN_RETRY_DELAY_MS, backoffMs);
    return {
      nextAttemptMs,
      resetsAtIso: new Date(nextAttemptMs).toISOString(),
      source: "backoff",
    };
  }

  private isAgentStillInLimitState(agent: PaseoAgent): boolean {
    if (agent.status !== "error" && !(agent.lastError && isLimitError(agent.lastError))) {
      return false;
    }
    return isLimitError(agent.lastError);
  }

  private async listAllAgents(paseo: PaseoApi): Promise<PaseoAgent[]> {
    const out: PaseoAgent[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      try {
        const res = await paseo.agents.list({
          page: { limit: 200, ...(cursor ? { cursor } : {}) },
        });
        for (const entry of res.entries) {
          out.push(entry.agent);
        }
        const next = res.pageInfo?.nextCursor ?? undefined;
        if (!res.pageInfo?.hasMore || !next || next === cursor) break;
        cursor = next;
      } catch (error) {
        console.warn("[auto-continue] failed to list agents:", error);
        break;
      }
    }
    return out;
  }

  private async readLatestTurnErrorFromTimeline(
    paseo: PaseoApi,
    agentId: string,
  ): Promise<string | null> {
    try {
      const page = await paseo.agents.ref(agentId).timeline.refetch({
        direction: "tail",
        limit: 1,
        wholeTurns: true,
      });
      for (let i = page.entries.length - 1; i >= 0; i--) {
        const item = page.entries[i].item;
        if (item.type === "error" && isLimitError(item.message)) {
          return item.message;
        }
      }
    } catch {
      // Ignore timeline fetch errors on fallback inspection.
    }
    return null;
  }

  private async safeReadSettings(): Promise<AutoContinueSettings> {
    try {
      return await this.readSettings();
    } catch {
      return DEFAULT_SETTINGS;
    }
  }

  private clearTimer(agentId: string): void {
    const timer = this.timers.get(agentId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.timers.delete(agentId);
    }
  }

  private clearWatchdog(agentId: string): void {
    const timer = this.watchdogs.get(agentId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.watchdogs.delete(agentId);
    }
  }

  private withAgentLock<T>(agentId: string, work: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(agentId) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(work);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(agentId, tail);
    void tail.then(() => {
      if (this.locks.get(agentId) === tail) {
        this.locks.delete(agentId);
      }
    });
    return run;
  }

  private async commit(): Promise<void> {
    const list = this.snapshot();
    for (const listener of this.listeners) {
      try {
        listener(list);
      } catch (error) {
        console.error("[auto-continue] subscriber error:", error);
      }
    }
    await this.store.save(list);
  }
}
