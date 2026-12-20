import type { PluginClientContext, PluginComposer } from "@getpaseo/plugin/client";
import { useSyncExternalStore } from "react";
import {
  historyDeleteRpc,
  historyListRpc,
  improveTextRpc,
  processAudioRpc,
  type SmartAction,
  type SmartHistoryEntry,
} from "../shared/contracts";
import { startMicCapture, type AudioCaptureHandle } from "./audio-capture";

export type SmartPhase = "idle" | "listening" | "processing" | "ready" | "error";

export interface SmartDictationState {
  phase: SmartPhase;
  elapsedSec: number;
  level: number;
  rawText: string;
  finalText: string;
  previousPrompt: string;
  canUndo: boolean;
  action: SmartAction;
  summary: string;
  error: string | null;
  agentId: string | null;
  workspaceId: string | null;
}

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x4000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

class SmartDictationStore {
  private client: PluginClientContext | null = null;
  private listeners = new Set<() => void>();
  private state: SmartDictationState = {
    phase: "idle",
    elapsedSec: 0,
    level: 0,
    rawText: "",
    finalText: "",
    previousPrompt: "",
    canUndo: false,
    action: "noop",
    summary: "",
    error: null,
    agentId: null,
    workspaceId: null,
  };

  private capture: AudioCaptureHandle | null = null;
  private chunks: Uint8Array[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private hidePillTimer: ReturnType<typeof setTimeout> | null = null;
  private startedAtMs = 0;
  private activeComposer: PluginComposer | null = null;
  private undoComposer: PluginComposer | null = null;

  connect(client: PluginClientContext): () => void {
    this.client = client;
    return () => {
      void this.cleanupCapture();
      this.client = null;
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): SmartDictationState => this.state;

  bindComposer(composer: PluginComposer): void {
    this.activeComposer = composer;
  }

  private setState(patch: Partial<SmartDictationState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener();
    }
  }

  private clearHideTimer(): void {
    if (this.hidePillTimer) {
      clearTimeout(this.hidePillTimer);
      this.hidePillTimer = null;
    }
  }

  private scheduleHideReadyPill(): void {
    this.clearHideTimer();
    this.hidePillTimer = setTimeout(() => {
      if (this.state.phase === "ready") {
        this.setState({ phase: "idle" });
      }
    }, 30_000);
  }

  private resolveTargetComposer(explicit?: PluginComposer): PluginComposer | null {
    if (explicit) return explicit;
    if (this.client) {
      const focused = this.client.composers({ focused: true });
      if (focused.length > 0) return focused[0];
    }
    return this.activeComposer;
  }

  private async cleanupCapture(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const handle = this.capture;
    this.capture = null;
    if (handle) {
      await handle.stop().catch(() => undefined);
    }
  }

  async toggleRecord(options?: {
    composer?: PluginComposer;
    agentId?: string | null;
    workspaceId?: string | null;
  }): Promise<void> {
    if (this.state.phase === "processing") return;
    if (this.state.phase === "listening") {
      await this.stopAndProcess(options?.composer);
      return;
    }
    await this.startRecording(options);
  }

  private async startRecording(options?: {
    composer?: PluginComposer;
    agentId?: string | null;
    workspaceId?: string | null;
  }): Promise<void> {
    if (!this.client) return;
    const composer = this.resolveTargetComposer(options?.composer);
    if (composer) this.activeComposer = composer;

    this.clearHideTimer();
    this.chunks = [];
    this.startedAtMs = Date.now();
    this.setState({
      phase: "listening",
      elapsedSec: 0,
      level: 0,
      error: null,
      agentId: options?.agentId ?? this.state.agentId,
      workspaceId: options?.workspaceId ?? this.state.workspaceId,
    });

    try {
      this.capture = await startMicCapture({
        onChunk: (chunk) => {
          this.chunks.push(decodeBase64(chunk.audioBase64));
        },
        onLevel: (level) => {
          if (this.state.phase === "listening") {
            this.setState({ level });
          }
        },
        onError: (err) => {
          this.setState({ phase: "error", error: err.message });
          void this.cleanupCapture();
        },
      });
      this.timer = setInterval(() => {
        if (this.state.phase === "listening") {
          this.setState({
            elapsedSec: Math.max(0, Math.floor((Date.now() - this.startedAtMs) / 1000)),
          });
        }
      }, 250);
    } catch (err) {
      await this.cleanupCapture();
      this.setState({
        phase: "error",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async stopAndProcess(explicitComposer?: PluginComposer): Promise<void> {
    if (!this.client) return;
    const composer = this.resolveTargetComposer(explicitComposer);
    if (composer) this.activeComposer = composer;

    await this.cleanupCapture();
    const currentPrompt = composer?.prompt ?? "";

    const totalLen = this.chunks.reduce((acc, c) => acc + c.length, 0);
    if (totalLen < 320) {
      this.chunks = [];
      this.setState({
        phase: "idle",
        level: 0,
        elapsedSec: 0,
      });
      return;
    }

    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const part of this.chunks) {
      merged.set(part, offset);
      offset += part.length;
    }
    this.chunks = [];

    this.setState({
      phase: "processing",
      level: 0,
      summary: "ASR → DeepSeek…",
      error: null,
    });

    try {
      const res = await this.client.rpc(processAudioRpc, {
        audioBase64: encodeBase64(merged),
        sampleRate: 16000,
        currentPrompt,
        agentId: this.state.agentId,
        workspaceId: this.state.workspaceId,
      });

      if (!res.ok) {
        this.setState({
          phase: "error",
          error: res.error ?? "Не удалось обработать запись",
        });
        return;
      }

      if (res.action === "noop") {
        this.setState({
          phase: "ready",
          rawText: res.rawText,
          finalText: currentPrompt,
          action: "noop",
          summary: res.summary,
          canUndo: false,
        });
        this.scheduleHideReadyPill();
        return;
      }

      if (composer) {
        this.undoComposer = composer;
        composer.setPrompt(res.finalText);
      }

      this.setState({
        phase: "ready",
        rawText: res.rawText,
        finalText: res.finalText,
        previousPrompt: currentPrompt,
        canUndo: Boolean(composer) && currentPrompt !== res.finalText,
        action: res.action,
        summary: res.summary,
        error: null,
      });
      this.scheduleHideReadyPill();
    } catch (err) {
      this.setState({
        phase: "error",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async improveCurrent(explicitComposer?: PluginComposer): Promise<boolean> {
    if (!this.client || this.state.phase === "processing" || this.state.phase === "listening") {
      return false;
    }
    const composer = this.resolveTargetComposer(explicitComposer);
    if (!composer || !composer.prompt.trim()) {
      return false;
    }
    this.activeComposer = composer;
    const currentPrompt = composer.prompt;

    this.clearHideTimer();
    this.setState({
      phase: "processing",
      summary: "DeepSeek улучшает…",
      error: null,
    });

    try {
      const res = await this.client.rpc(improveTextRpc, {
        currentPrompt,
        agentId: this.state.agentId,
        workspaceId: this.state.workspaceId,
      });
      if (!res.ok) {
        this.setState({
          phase: "error",
          error: res.error ?? "Не удалось улучшить текст",
        });
        return false;
      }
      this.undoComposer = composer;
      composer.setPrompt(res.finalText);
      this.setState({
        phase: "ready",
        rawText: res.rawText,
        finalText: res.finalText,
        previousPrompt: currentPrompt,
        canUndo: currentPrompt !== res.finalText,
        action: res.action,
        summary: res.summary,
        error: null,
      });
      this.scheduleHideReadyPill();
      return true;
    } catch (err) {
      this.setState({
        phase: "error",
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  undo(explicitComposer?: PluginComposer): boolean {
    const composer = this.resolveTargetComposer(explicitComposer ?? this.undoComposer ?? undefined);
    if (!composer || !this.state.canUndo) return false;
    composer.setPrompt(this.state.previousPrompt);
    this.setState({
      phase: "idle",
      canUndo: false,
      summary: "Откачено",
    });
    return true;
  }

  applyRaw(explicitComposer?: PluginComposer): boolean {
    const composer = this.resolveTargetComposer(explicitComposer ?? this.undoComposer ?? undefined);
    if (!composer || !this.state.rawText.trim()) return false;
    const prev = composer.prompt;
    this.undoComposer = composer;
    composer.setPrompt(this.state.rawText);
    this.setState({
      previousPrompt: prev,
      canUndo: prev !== this.state.rawText,
      summary: "Подставлен сырой ASR",
    });
    return true;
  }

  insertText(text: string, explicitComposer?: PluginComposer): boolean {
    const composer = this.resolveTargetComposer(explicitComposer);
    if (!composer) return false;
    const prev = composer.prompt;
    this.undoComposer = composer;
    composer.setPrompt(text);
    this.setState({
      previousPrompt: prev,
      canUndo: prev !== text,
      summary: "Вставлено из истории",
    });
    return true;
  }

  dismissStatus(): void {
    this.clearHideTimer();
    this.setState({ phase: "idle", error: null });
  }

  async loadHistory(limit = 20): Promise<SmartHistoryEntry[]> {
    if (!this.client) return [];
    const res = await this.client.rpc(historyListRpc, { limit });
    return res.entries;
  }

  async deleteHistoryEntry(id: string): Promise<boolean> {
    if (!this.client) return false;
    const res = await this.client.rpc(historyDeleteRpc, { id });
    return res.ok;
  }
}

export const smartDictationStore = new SmartDictationStore();

export function useSmartDictationState(): SmartDictationState {
  return useSyncExternalStore(
    smartDictationStore.subscribe,
    smartDictationStore.getSnapshot,
    smartDictationStore.getSnapshot,
  );
}
