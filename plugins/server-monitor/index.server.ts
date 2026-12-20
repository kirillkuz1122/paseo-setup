import type { PluginServerContext } from "@getpaseo/plugin/server";
import { SecurityMonitorService } from "./server/security";
import { collectServerStats, type CpuSample } from "./server/stats";
import { discoverServerUsage, fetchServerUsage, serverUsageInputSchema } from "./server/usage";
import {
  ackSecurityAlertsRpc,
  getSecuritySnapshotRpc,
  runSecurityScanRpc,
  sendTestPushRpc,
  streamSecurityAlerts,
  toggleIpBlockRpc,
} from "./shared/security";
import { getServerStatsRpc, streamServerStats } from "./shared/stats";

export default function contribute(server: PluginServerContext) {
  let latestCpuSample: CpuSample | null = null;
  const securityMonitor = new SecurityMonitorService();
  securityMonitor.start();

  server.handle(getServerStatsRpc, async () => {
    const result = await collectServerStats(latestCpuSample);
    latestCpuSample = result.cpuSample;
    return result.stats;
  });

  server.handle(streamServerStats, async (input, context) => {
    const intervalMs = Math.min(10_000, Math.max(1_500, input.intervalMs ?? 2_500));
    let localSample = latestCpuSample;
    let inFlight = false;

    const pushTick = async () => {
      if (context.signal.aborted || inFlight) return;
      inFlight = true;
      try {
        const result = await collectServerStats(localSample);
        localSample = result.cpuSample;
        latestCpuSample = result.cpuSample;
        if (!context.signal.aborted) {
          await context.push(result.stats);
        }
      } finally {
        inFlight = false;
      }
    };

    await pushTick();
    if (context.signal.aborted) return;

    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        void pushTick();
      }, intervalMs);

      context.signal.addEventListener(
        "abort",
        () => {
          clearInterval(timer);
          resolve();
        },
        { once: true },
      );
    });
  });

  server.handle(getSecuritySnapshotRpc, async () => {
    return securityMonitor.getSnapshot();
  });

  server.handle(runSecurityScanRpc, async (input) => {
    return securityMonitor.scan(input.notifyPush ?? true);
  });

  server.handle(sendTestPushRpc, async () => {
    return securityMonitor.sendTestPush();
  });

  server.handle(ackSecurityAlertsRpc, async () => {
    return securityMonitor.acknowledgeAll();
  });

  server.handle(toggleIpBlockRpc, async (input) => {
    return securityMonitor.toggleIpBlock(input.ip, input.block, input.reason);
  });

  server.handle(streamSecurityAlerts, async (_input, context) => {
    const initial = await securityMonitor.getSnapshot();
    if (context.signal.aborted) return;
    await context.push(initial);

    await new Promise<void>((resolve) => {
      const unsubscribe = securityMonitor.subscribe((snapshot) => {
        if (context.signal.aborted) return;
        void context.push(snapshot);
      });

      context.signal.addEventListener(
        "abort",
        () => {
          unsubscribe();
          resolve();
        },
        { once: true },
      );
    });
  });

  server.registerUsageSource({
    id: "server-monitor",
    label: "Server Monitor",
    icon: "icon.svg",
    input: serverUsageInputSchema,
    discover: discoverServerUsage,
    fetch: () => fetchServerUsage(),
  });

  return () => {
    securityMonitor.stop();
  };
}
