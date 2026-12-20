import os from "node:os";
import {
  toneFromUsedPct,
  type UsageAccount,
  type UsageReport,
  type UsageScope,
  type UsageWindow,
} from "@getpaseo/plugin/server/usage";
import { z } from "zod";
import { collectServerStats } from "./stats";

export const serverUsageInputSchema = z.object({
  host: z.string(),
}).strict();

function makeWindow(id: string, label: string, shortLabel: string, usedPct: number): UsageWindow {
  const rounded = Math.round(usedPct);
  return {
    id,
    label,
    shortLabel,
    summary: true,
    usedPct: rounded,
    remainingPct: Math.max(0, 100 - rounded),
    tone: toneFromUsedPct(rounded),
  };
}

export async function discoverServerUsage(scope: UsageScope): Promise<UsageAccount[]> {
  if (scope.kind !== "global") return [];
  const host = os.hostname();
  return [
    {
      key: "local-host",
      label: `${host} (${os.cpus().length} vCPU)`,
      harness: "Linux",
      input: { host },
    },
  ];
}

export async function fetchServerUsage(): Promise<UsageReport> {
  const { stats } = await collectServerStats();
  const topProcsText =
    stats.topProcesses.length > 0
      ? stats.topProcesses
          .slice(0, 3)
          .map((proc) => `${proc.name} ${proc.cpuPct}%`)
          .join(", ")
      : "idle";

  return {
    status: "available",
    planLabel: `${stats.cpuCount} vCPU · ${stats.ramTotalGb.toFixed(1)} GB`,
    observedAt: stats.collectedAt,
    windows: [
      makeWindow("cpu", "CPU load", "CPU", stats.cpuUsedPct),
      makeWindow("ram", "RAM used", "RAM", stats.ramUsedPct),
      makeWindow("disk", "Disk (/)", "Disk", stats.disk.usedPct),
    ],
    balances: [],
    details: [
      {
        id: "ram_gb",
        label: "RAM",
        value: `${stats.ramUsedGb.toFixed(2)} / ${stats.ramTotalGb.toFixed(2)} GB`,
        tone: toneFromUsedPct(stats.ramUsedPct),
      },
      {
        id: "disk_gb",
        label: "Disk (/)",
        value: `${stats.disk.usedGb.toFixed(2)} / ${stats.disk.totalGb.toFixed(2)} GB (free ${stats.disk.freeGb.toFixed(2)} GB)`,
        tone: toneFromUsedPct(stats.disk.usedPct),
      },
      {
        id: "load_avg",
        label: "Load avg (1/5/15m)",
        value: `${stats.loadAvg[0].toFixed(2)} / ${stats.loadAvg[1].toFixed(2)} / ${stats.loadAvg[2].toFixed(2)}`,
      },
      {
        id: "top_procs",
        label: "Top CPU",
        value: topProcsText,
      },
    ],
  };
}
