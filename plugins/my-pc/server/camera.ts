import { spawn } from "node:child_process";
import { homedir } from "node:os";
import type { CameraEvent } from "../shared/contracts";

// Fixed device and SSH host. No shell parameters come from the client.
const CAPTURE = `exec ffmpeg -hide_banner -nostdin -loglevel error -f v4l2 -input_format mjpeg -video_size 1280x720 -i /dev/video0 -an -map 0:v:0 -vf 'fps=3,scale=960:540' -threads 2 -c:v mjpeg -q:v 5 -flush_packets 1 -f image2pipe pipe:1
`;

const SOI = Buffer.from([255, 216]);
const EOI = Buffer.from([255, 217]);
const LIMIT = 384 * 1024;

// SSH may split either JPEG marker or deliver several frames in one chunk.
export function jpegReader(onFrame: (jpeg: Buffer) => void) {
  let pending = Buffer.alloc(0);
  return (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length) {
      const start = pending.indexOf(SOI);
      if (start < 0) {
        pending = pending.subarray(-1);
        break;
      }
      pending = pending.subarray(start);
      const end = pending.indexOf(EOI, 2);
      if (end < 0) {
        if (pending.length > LIMIT) pending = pending.subarray(-1);
        break;
      }
      if (end + 2 <= LIMIT) onFrame(pending.subarray(0, end + 2));
      pending = pending.subarray(end + 2);
    }
  };
}

function capture() {
  const child = spawn("ssh", [
    "-F", homedir() + "/.ssh/config", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=6",
    "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=2", "mypc", "bash", "-s",
  ], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.on("error", () => {}); // ssh may exit before reading stdin
  child.stdin.end(CAPTURE);
  return child;
}

type Viewer = { signal: AbortSignal; push(event: CameraEvent): Promise<void> };

export function cameraFeed(open = capture) {
  const viewers = new Set<Viewer>();
  const busy = new WeakSet<Viewer>();
  let stop: (() => void) | undefined;
  const remove = (v: Viewer) => {
    viewers.delete(v);
    if (!viewers.size) stop?.();
  };
  const start = () => {
    const child = open();
    let error = "";
    const timeout = setTimeout(() => fail("Камера не прислала кадр. Проверь подключение."), 15000);
    const close = () => {
      if (stop !== close) return;
      stop = undefined;
      clearTimeout(timeout);
      child.kill();
    };
    stop = close;
    function fail(message: string) {
      if (stop !== close) return;
      close();
      for (const v of viewers) void v.push({ type: "error", message }).catch(() => {});
      viewers.clear();
    }
    child.on("error", () => fail("Не удалось подключиться к ПК."));
    child.stderr.on("data", chunk => { error = (error + chunk).slice(-1024); });
    child.on("close", () => fail(/busy/i.test(error) ? "Камеру заняло другое приложение."
      : /permission denied/i.test(error) ? "Нет доступа к камере или ПК."
      : /no such file|not found/i.test(error) ? "Проверь камеру и FFmpeg на ПК."
      : "Связь с камерой прервалась."));
    child.stdout.on("data", jpegReader(frame => {
      if (stop !== close) return;
      timeout.refresh();
      const event: CameraEvent = { type: "frame", jpeg: frame.toString("base64") };
      for (const v of viewers) {
        if (v.signal.aborted || busy.has(v)) continue;
        busy.add(v);
        void v.push(event).catch(() => remove(v)).finally(() => busy.delete(v));
      }
    }));
  };
  return {
    subscribe(viewer: Viewer) {
      if (viewer.signal.aborted) return;
      viewers.add(viewer);
      viewer.signal.addEventListener("abort", () => remove(viewer), { once: true });
      if (!stop) start();
    },
    dispose() {
      viewers.clear();
      stop?.();
    },
  };
}
