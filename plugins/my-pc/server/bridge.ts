import { spawn } from "node:child_process";
import type { PcStatus } from "../shared/contracts";

/** Запускает bash-скрипт на ПК через мост `ssh mypc` (на ПК логин-шелл fish, поэтому bash -s). */
export function onPc(script: string, timeoutMs = 20_000): Promise<{ code: number | null; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) => {
    const p = spawn("ssh", ["-o", "ConnectTimeout=5", "-o", "BatchMode=yes", "mypc", "bash", "-s"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.stderr.on("data", (d: Buffer) => err.push(d));
    p.on("error", (e) => err.push(Buffer.from(String(e))));
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString("utf8").trim() });
    });
    p.stdin.end(script);
  });
}

// Статус НЕ трогает heartbeat — иначе smart-lock решит, что Claude работает.
const STATUS = `
D=~/.config/claude-bridge
L=0; [ -f "$D/lock/active" ] && L=1
if [ -f "$D/heartbeat" ]; then H=$(( $(date +%s) - $(stat -c %Y "$D/heartbeat") )); else H=-1; fi
echo "$L $H"
`;

export async function readStatus(): Promise<PcStatus> {
  const r = await onPc(STATUS, 10_000);
  const at = Date.now();
  if (r.code !== 0) {
    return { online: false, locked: false, heartbeatAge: null, at, error: r.stderr.split("\n").pop() || "мост не отвечает" };
  }
  const [l, h] = r.stdout.toString("utf8").trim().split(/\s+/);
  const hb = Number(h);
  return { online: true, locked: l === "1", heartbeatAge: Number.isFinite(hb) && hb >= 0 ? hb : null, at, error: null };
}

export async function unlock() {
  const r = await onPc(`~/.local/bin/pc-unlock >/tmp/my-pc-unlock.log 2>&1; echo rc=$?`, 20_000);
  const ok = r.code === 0 && r.stdout.toString().includes("rc=0");
  return { ok, message: ok ? "ПК разблокирован" : `Не вышло: ${r.stderr || r.stdout.toString()}` };
}

export async function lock() {
  // фоновые процессы локера (overlay, сторож) отвязываем от ssh, иначе сессия не закроется
  const r = await onPc(`setsid ~/.local/bin/pc-lock-work >/tmp/my-pc-lock.log 2>&1 </dev/null & sleep 2; cat /tmp/my-pc-lock.log`, 20_000);
  const text = r.stdout.toString();
  const ok = r.code === 0 && /work-lock ON|already locked/.test(text);
  return { ok, message: ok ? "Work-локер включён" : `Не вышло: ${r.stderr || text}` };
}

export async function screenshot() {
  const r = await onPc(`. ~/.config/claude-bridge/env 2>/dev/null; maim -u -f jpg -m 6 | base64 -w0`, 30_000);
  const b64 = r.stdout.toString("utf8").trim();
  const ok = r.code === 0 && b64.length > 100;
  return { ok, jpegBase64: ok ? b64 : "", message: ok ? "" : `Скриншот не снят: ${r.stderr}` };
}
