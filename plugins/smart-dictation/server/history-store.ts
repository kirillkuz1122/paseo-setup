import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { SmartAction, SmartHistoryEntry } from "../shared/contracts";

const MAX_ENTRIES = 30;

function resolveHistoryPath(): string {
  const paseoHome = process.env.PASEO_HOME?.trim() || path.join(homedir(), ".paseo");
  return path.join(paseoHome, "plugin-data", "smart-dictation", "history.json");
}

export class HistoryStore {
  private readonly filePath: string;
  private entries: SmartHistoryEntry[] = [];
  private loaded = false;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(filePath?: string) {
    this.filePath = filePath ?? resolveHistoryPath();
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this.entries = parsed.filter(
          (item): item is SmartHistoryEntry =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof item.id === "string" &&
            typeof item.finalText === "string",
        );
      }
    } catch {
      this.entries = [];
    }
  }

  async list(limit = 20): Promise<SmartHistoryEntry[]> {
    await this.load();
    return this.entries.slice(0, Math.max(1, Math.min(limit, MAX_ENTRIES)));
  }

  async add(entry: {
    id: string;
    agentId: string | null;
    workspaceId: string | null;
    rawText: string;
    finalText: string;
    previousPrompt: string;
    action: SmartAction;
    summary: string;
    mode: string;
    model: string;
  }): Promise<void> {
    await this.load();
    this.entries.unshift({
      ...entry,
      createdAt: Date.now(),
    });
    if (this.entries.length > MAX_ENTRIES) {
      this.entries.length = MAX_ENTRIES;
    }
    await this.persist();
  }

  async remove(id: string): Promise<boolean> {
    await this.load();
    const before = this.entries.length;
    this.entries = this.entries.filter((item) => item.id !== id);
    if (this.entries.length !== before) {
      await this.persist();
      return true;
    }
    return false;
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify(this.entries, null, 2);
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        const dir = path.dirname(this.filePath);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
        await writeFile(tmp, snapshot, { encoding: "utf8", mode: 0o600 });
        await rename(tmp, this.filePath);
      });
    return this.writeChain;
  }
}
