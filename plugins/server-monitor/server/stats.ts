import { execFile } from "node:child_process";
import { statfsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import { promisify } from "node:util";
import type { ProcessInfo, ServerStats } from "../shared/stats";

const execFileAsync = promisify(execFile);

export interface CpuSample {
  idle: number;
  total: number;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, round1(value)));
}

export async function readCpuSample(): Promise<CpuSample | null> {
  try {
    const raw = await readFile("/proc/stat", "utf8");
    const firstLine = raw.split("\n", 1)[0];
    if (!firstLine?.startsWith("cpu ")) return null;
    const parts = firstLine
      .trim()
      .split(/\s+/)
      .slice(1)
      .map((item) => Number.parseFloat(item))
      .filter((num) => Number.isFinite(num));
    if (parts.length < 4) return null;
    const idle = parts[3] + (parts[4] ?? 0);
    const total = parts.reduce((sum, num) => sum + num, 0);
    return { idle, total };
  } catch {
    return null;
  }
}

function computeCpuPct(prev: CpuSample | null, next: CpuSample | null): number {
  if (!prev || !next) return 0;
  const totalDelta = next.total - prev.total;
  const idleDelta = next.idle - prev.idle;
  if (totalDelta <= 0) return 0;
  return clampPct(((totalDelta - idleDelta) / totalDelta) * 100);
}

async function readMemoryStats(): Promise<{
  ramUsedGb: number;
  ramTotalGb: number;
  ramUsedPct: number;
  swapUsedGb: number;
  swapTotalGb: number;
  swapUsedPct: number;
}> {
  try {
    const raw = await readFile("/proc/meminfo", "utf8");
    const valuesKb = new Map<string, number>();
    for (const line of raw.split("\n")) {
      const match = /^([A-Za-z0-9_()]+):\s+(\d+)/.exec(line);
      if (match) {
        valuesKb.set(match[1], Number.parseInt(match[2], 10));
      }
    }
    const memTotalKb = valuesKb.get("MemTotal") ?? os.totalmem() / 1024;
    const memAvailKb =
      valuesKb.get("MemAvailable") ??
      (valuesKb.get("MemFree") ?? 0) +
        (valuesKb.get("Buffers") ?? 0) +
        (valuesKb.get("Cached") ?? 0);
    const memUsedKb = Math.max(0, memTotalKb - memAvailKb);
    const kbToGb = (kb: number) => round2(kb / (1024 * 1024));

    const swapTotalKb = valuesKb.get("SwapTotal") ?? 0;
    const swapFreeKb = valuesKb.get("SwapFree") ?? 0;
    const swapUsedKb = Math.max(0, swapTotalKb - swapFreeKb);

    return {
      ramUsedGb: kbToGb(memUsedKb),
      ramTotalGb: kbToGb(memTotalKb),
      ramUsedPct: memTotalKb > 0 ? clampPct((memUsedKb / memTotalKb) * 100) : 0,
      swapUsedGb: kbToGb(swapUsedKb),
      swapTotalGb: kbToGb(swapTotalKb),
      swapUsedPct: swapTotalKb > 0 ? clampPct((swapUsedKb / swapTotalKb) * 100) : 0,
    };
  } catch {
    const total = os.totalmem();
    const used = Math.max(0, total - os.freemem());
    const bytesToGb = (bytes: number) => round2(bytes / 1024 ** 3);
    return {
      ramUsedGb: bytesToGb(used),
      ramTotalGb: bytesToGb(total),
      ramUsedPct: total > 0 ? clampPct((used / total) * 100) : 0,
      swapUsedGb: 0,
      swapTotalGb: 0,
      swapUsedPct: 0,
    };
  }
}

function readDiskStats(mount = "/"): ServerStats["disk"] {
  const fsStats = statfsSync(mount);
  const blockSize = fsStats.bsize;
  const totalBytes = fsStats.blocks * blockSize;
  const usedBytes = Math.max(0, (fsStats.blocks - fsStats.bfree) * blockSize);
  const freeBytes = fsStats.bavail * blockSize;
  const usableTotalBytes = usedBytes + freeBytes;
  const bytesToGb = (bytes: number) => round2(bytes / 1024 ** 3);

  return {
    mount,
    usedGb: bytesToGb(usedBytes),
    totalGb: bytesToGb(totalBytes),
    freeGb: bytesToGb(freeBytes),
    usedPct: usableTotalBytes > 0 ? clampPct((usedBytes / usableTotalBytes) * 100) : 0,
  };
}

async function readTopProcesses(limit = 8): Promise<ProcessInfo[]> {
  try {
    const { stdout } = await execFileAsync(
      "ps",
      ["-eo", "pid=,comm=,%cpu=,%mem=,rss=", "--sort=-%cpu"],
      { timeout: 3000, maxBuffer: 256 * 1024 },
    );
    const items: ProcessInfo[] = [];
    for (const line of stdout.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const match = /^(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)$/.exec(trimmed);
      if (!match) continue;
      const pid = Number.parseInt(match[1], 10);
      const name = match[2];
      if (name === "ps") continue;
      const cpuPct = round1(Number.parseFloat(match[3]));
      const memPct = round1(Number.parseFloat(match[4]));
      const rssMb = round1(Number.parseInt(match[5], 10) / 1024);
      items.push({ pid, name, cpuPct, memPct, rssMb });
      if (items.length >= limit) break;
    }
    return items;
  } catch {
    return [];
  }
}

export async function collectServerStats(
  previousCpu?: CpuSample | null,
): Promise<{ stats: ServerStats; cpuSample: CpuSample | null }> {
  let prevSample = previousCpu ?? null;
  if (!prevSample) {
    prevSample = await readCpuSample();
    if (prevSample) {
      await new Promise<void>((resolve) => setTimeout(resolve, 180));
    }
  }

  const [nextSample, memory, topProcesses] = await Promise.all([
    readCpuSample(),
    readMemoryStats(),
    readTopProcesses(8),
  ]);

  const cpuCount = Math.max(1, os.cpus().length);
  const rawLoad = os.loadavg();
  const loadAvg: [number, number, number] = [
    round2(rawLoad[0] ?? 0),
    round2(rawLoad[1] ?? 0),
    round2(rawLoad[2] ?? 0),
  ];
  const cpuUsedPct =
    prevSample && nextSample
      ? computeCpuPct(prevSample, nextSample)
      : clampPct((loadAvg[0] / cpuCount) * 100);

  return {
    cpuSample: nextSample,
    stats: {
      hostname: os.hostname(),
      uptimeSeconds: Math.floor(os.uptime()),
      cpuCount,
      cpuUsedPct,
      loadAvg,
      ...memory,
      disk: readDiskStats("/"),
      topProcesses,
      collectedAt: new Date().toISOString(),
    },
  };
}
