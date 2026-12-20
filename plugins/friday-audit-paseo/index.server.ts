import { spawn } from "node:child_process";
import { readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  applyCartRpc,
  runAuditRpc,
  stateSub,
  type AuditJob,
  type AuditReport,
  type AuditState,
} from "./shared/contracts";

const AUDITS_DIR = path.join(os.homedir(), ".agents", "audits");
const RUN_AUDIT_BIN = process.env.FRIDAY_AUDIT_BIN?.trim() || path.join(os.homedir(), "plugins", "friday-audit", "run-audit");
const HERMES_BIN = process.env.HERMES_BIN?.trim() || path.join(os.homedir(), ".local", "bin", "hermes");
const POLL_MS = 4_000;

async function loadReports(): Promise<AuditReport[]> {
  try {
    const names = (await readdir(AUDITS_DIR))
      .filter((n) => /^20\d\d-\d\d-\d\d\.json$/.test(n))
      .sort()
      .reverse();
    const out: AuditReport[] = [];
    for (const name of names) {
      try {
        const raw = JSON.parse(await readFile(path.join(AUDITS_DIR, name), "utf8")) as Partial<AuditReport>;
        if (!raw.id) continue;
        out.push({
          id: String(raw.id),
          date: String(raw.date || raw.id),
          model: String(raw.model || "deepseek-v4.1-flash"),
          summary: String(raw.summary || ""),
          items: Array.isArray(raw.items) ? raw.items : [],
          applied_ids: Array.isArray(raw.applied_ids) ? raw.applied_ids.map(String) : [],
        });
      } catch {
        // skip malformed report
      }
    }
    return out;
  } catch {
    return [];
  }
}

export default function contribute(server: PluginServerContext) {
  const jobs = new Map<string, AuditJob>();
  const listeners = new Set<(s: AuditState) => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastState: AuditState | null = null;

  const snapshot = async (): Promise<AuditState> => {
    const reports = await loadReports();
    const latest = reports[0];
    const appliedSet = new Set(latest?.applied_ids ?? []);
    const pendingCount = latest ? latest.items.filter((i) => !appliedSet.has(i.id)).length : 0;
    const jobList = Array.from(jobs.values())
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, 8);
    return { reports, jobs: jobList, pendingCount };
  };

  const broadcast = async () => {
    lastState = await snapshot();
    for (const fn of listeners) fn(lastState);
  };

  const loop = async () => {
    await broadcast();
    timer = listeners.size ? setTimeout(loop, POLL_MS) : null;
  };

  const ensureLoop = () => {
    if (!timer) void loop();
  };

  const startProcessJob = (
    kind: string,
    title: string,
    cmd: string,
    args: string[],
    onSuccess?: () => Promise<void>,
  ) => {
    const id = Math.random().toString(36).slice(2, 10);
    const job: AuditJob = {
      id,
      kind,
      title,
      status: "running",
      startedAt: Date.now(),
      output: "",
    };
    jobs.set(id, job);
    void broadcast();

    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let buf = "";
    const append = (chunk: Buffer) => {
      buf = (buf + chunk.toString("utf8")).slice(-10_000);
      job.output = buf;
      void broadcast();
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("close", async (code) => {
      if (code === 0) {
        try {
          if (onSuccess) await onSuccess();
          job.status = "done";
        } catch (err) {
          job.status = "failed";
          job.output = `${buf}\n${err instanceof Error ? err.message : String(err)}`;
        }
      } else {
        job.status = "failed";
        job.output = `${buf}\nExited with code ${code ?? -1}`.trim();
      }
      void broadcast();
    });
    child.on("error", (err) => {
      job.status = "failed";
      job.output = err.message;
      void broadcast();
    });
  };

  server.handle(stateSub, async (_input, context) => {
    const push = (s: AuditState) => {
      if (!context.signal.aborted) void context.push(s);
    };
    listeners.add(push);
    if (lastState) push(lastState);
    ensureLoop();
    context.signal.addEventListener("abort", () => listeners.delete(push), { once: true });
  });

  server.handle(runAuditRpc, async () => {
    startProcessJob("Аудит", "Запуск аудита на DeepSeek V4.1 Flash (max)", RUN_AUDIT_BIN, []);
    return { ok: true, message: "Аудит запущен на DeepSeek V4.1 Flash (max) — результат появится через ~1 мин." };
  });

  server.handle(applyCartRpc, async (input) => {
    const reportPath = path.join(AUDITS_DIR, `${input.reportId}.json`);
    const raw = JSON.parse(await readFile(reportPath, "utf8")) as AuditReport;
    const selected = (raw.items || []).filter((it) => input.itemIds.includes(it.id));
    if (selected.length === 0) {
      return { ok: false, message: "Не найдены выбранные пункты в отчёте." };
    }

    const lines = [
      `Кирилл выбрал в корзине пятничного аудита (${input.reportId}) следующие пункты для установки. Выполни их аккуратно, проверь результат и кратко отчитайся по-русски:`,
      "",
      ...selected.map((it) => `- ${it.id} (${it.title}): ${it.apply_prompt || it.why}`),
    ];

    startProcessJob(
      "Установка",
      `Применение ${input.itemIds.join(", ")} через Hermes`,
      HERMES_BIN,
      ["-z", lines.join("\n"), "--reasoning", "max", "--accept-hooks"],
      async () => {
        const cur = JSON.parse(await readFile(reportPath, "utf8")) as AuditReport;
        const applied = new Set(cur.applied_ids || []);
        for (const id of input.itemIds) applied.add(id);
        cur.applied_ids = Array.from(applied).sort();
        await writeFile(reportPath, JSON.stringify(cur, null, 2), "utf8");
      },
    );

    return { ok: true, message: `Запущена установка ${selected.length} улучшений через Hermes (DeepSeek max).` };
  });

  return () => {
    if (timer) clearTimeout(timer);
    listeners.clear();
  };
}
