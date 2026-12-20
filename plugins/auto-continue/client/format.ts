export function formatClockTime(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  const now = new Date();
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return time;
  const day = date.toLocaleDateString([], { month: "short", day: "numeric" });
  return `${day}, ${time}`;
}

export function formatCountdown(targetIso: string | null, nowMs: number): string {
  if (!targetIso) return "скоро";
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) return "скоро";
  const diffSec = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
  if (diffSec <= 2) return "сейчас";
  if (diffSec < 60) return `${diffSec}с`;
  const totalMin = Math.floor(diffSec / 60);
  const remSec = diffSec % 60;
  if (totalMin < 60) {
    return totalMin < 5 && remSec > 0 ? `${totalMin}м ${remSec}с` : `${totalMin}м`;
  }
  const hours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (hours < 24) {
    return remMin > 0 ? `${hours}ч ${remMin}м` : `${hours}ч`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}д ${remHours}ч` : `${days}д`;
}
