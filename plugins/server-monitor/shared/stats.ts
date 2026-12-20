import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const ProcessInfoSchema = z.object({
  pid: z.number(),
  name: z.string(),
  cpuPct: z.number(),
  memPct: z.number(),
  rssMb: z.number(),
});

export const DiskInfoSchema = z.object({
  mount: z.string(),
  usedGb: z.number(),
  totalGb: z.number(),
  freeGb: z.number(),
  usedPct: z.number(),
});

export const ServerStatsSchema = z.object({
  hostname: z.string(),
  uptimeSeconds: z.number(),
  cpuCount: z.number(),
  cpuUsedPct: z.number(),
  loadAvg: z.tuple([z.number(), z.number(), z.number()]),
  ramUsedGb: z.number(),
  ramTotalGb: z.number(),
  ramUsedPct: z.number(),
  swapUsedGb: z.number(),
  swapTotalGb: z.number(),
  swapUsedPct: z.number(),
  disk: DiskInfoSchema,
  topProcesses: z.array(ProcessInfoSchema),
  collectedAt: z.string(),
});

export type ServerStats = z.infer<typeof ServerStatsSchema>;
export type ProcessInfo = z.infer<typeof ProcessInfoSchema>;

export const getServerStatsRpc = defineRpc({
  name: "server_monitor.get_stats",
  input: z.object({}),
  output: ServerStatsSchema,
});

export const streamServerStats = defineSubscription({
  name: "server_monitor.stream_stats",
  input: z.object({
    intervalMs: z.number().optional(),
  }),
  event: ServerStatsSchema,
});
