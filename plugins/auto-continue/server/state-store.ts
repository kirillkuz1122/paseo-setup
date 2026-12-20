import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { AgentLimitStateSchema, type AgentLimitState } from "../shared/contracts";

const PersistedStoreSchema = z.object({
  version: z.literal(1),
  states: z.array(AgentLimitStateSchema),
});

export function defaultStateFilePath(): string {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  return join(home, "plugin-settings", "auto-continue", "runtime-state.json");
}

export class LimitStateStore {
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string = defaultStateFilePath()) {}

  async load(): Promise<AgentLimitState[]> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = PersistedStoreSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return [];
      return parsed.data.states;
    } catch {
      return [];
    }
  }

  save(states: readonly AgentLimitState[]): Promise<void> {
    const payload = JSON.stringify(
      {
        version: 1,
        states,
      },
      null,
      2,
    );
    const task = this.writeChain.then(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      await writeFile(tmp, payload, "utf8");
      await rename(tmp, this.filePath);
    });
    this.writeChain = task.catch((error: unknown) => {
      console.error("[auto-continue] failed to persist state:", error);
    });
    return task;
  }
}
