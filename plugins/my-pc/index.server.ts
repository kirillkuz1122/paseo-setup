import { cameraFeed } from "./server/camera";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { cameraSub, lockRpc, shotRpc, statusSub, unlockRpc, type PcStatus } from "./shared/contracts";
import { lock, readStatus, screenshot, unlock } from "./server/bridge";

const POLL_MS = 5_000;

export default function contribute(server: PluginServerContext) {
  let last: PcStatus | null = null;
  const listeners = new Set<(s: PcStatus) => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let polling = false;

  const poll = async () => {
    if (polling) return;
    polling = true;
    try {
      last = await readStatus();
      for (const l of listeners) l(last);
    } finally {
      polling = false;
    }
  };
  const loop = async () => {
    await poll();
    timer = listeners.size ? setTimeout(loop, POLL_MS) : null;
  };
  const ensureLoop = () => {
    if (!timer && !polling) void loop();
  };

  server.handle(statusSub, async (_input, context) => {
    const push = (s: PcStatus) => {
      if (!context.signal.aborted) void context.push(s);
    };
    listeners.add(push);
    if (last) push(last);
    ensureLoop();
    context.signal.addEventListener("abort", () => listeners.delete(push), { once: true });
  });

  server.handle(unlockRpc, async () => {
    const r = await unlock();
    void poll();
    return r;
  });

  server.handle(lockRpc, async () => {
    const r = await lock();
    void poll();
    return r;
  });

  const camera = cameraFeed();
  server.handle(cameraSub, (_input, context) => camera.subscribe(context));
  server.handle(shotRpc, async () => screenshot());

  return () => {
    if (timer) clearTimeout(timer);
    listeners.clear();
    camera.dispose();
  };
}
