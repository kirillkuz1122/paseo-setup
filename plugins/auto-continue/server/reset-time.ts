import type { PaseoApi } from "@getpaseo/client";
import { normalizeLimitText } from "../shared/limit-detection";

export interface ResolvedResetTime {
  resetsAtMs: number;
  source: "error_text" | "usage_api";
}

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function getZonedWallParts(epochMs: number, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(new Date(epochMs));
  const lookup = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find((p) => p.type === type)?.value ?? "0";
    return Number.parseInt(raw, 10);
  };
  return {
    year: lookup("year"),
    month: lookup("month"),
    day: lookup("day"),
    hour: lookup("hour") % 24,
    minute: lookup("minute"),
    second: lookup("second"),
  };
}

function zonedWallTimeToEpochMs(input: {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  timeZone: string;
}): number {
  const targetAsUtc = Date.UTC(
    input.year,
    input.month - 1,
    input.day,
    input.hour,
    input.minute,
    input.second,
    0,
  );
  let guess = targetAsUtc;
  for (let i = 0; i < 3; i++) {
    const actual = getZonedWallParts(guess, input.timeZone);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0,
    );
    const diff = targetAsUtc - actualAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function addDaysWall(year: number, month: number, day: number, deltaDays: number): {
  year: number;
  month: number;
  day: number;
} {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function parseRelativeResetMs(text: string, referenceMs: number): number | null {
  const relMatch =
    /\b(?:resets?\s+(?:in|after)|try again\s+(?:in|after)|retry\s+(?:in|after)|available\s+in)\s+([^.,\n;]+)/i.exec(
      text,
    );
  if (!relMatch) return null;

  const span = relMatch[1];
  let totalMs = 0;
  let matched = false;
  const unitRegex = /(\d+)\s*(d|days?|h|hr|hrs|hours?|m|min|mins|minutes?|s|sec|secs|seconds?)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = unitRegex.exec(span)) !== null) {
    const value = Number.parseInt(m[1], 10);
    const unit = m[2].toLowerCase();
    if (!Number.isFinite(value)) continue;
    matched = true;
    if (unit.startsWith("d")) totalMs += value * 86_400_000;
    else if (unit.startsWith("h")) totalMs += value * 3_600_000;
    else if (unit.startsWith("m")) totalMs += value * 60_000;
    else if (unit.startsWith("s")) totalMs += value * 1_000;
  }
  if (!matched || totalMs <= 0) return null;
  return referenceMs + totalMs;
}

function parseClockResetMs(text: string, referenceMs: number): number | null {
  // Matches e.g.:
  // "resets 1pm (America/New_York)"
  // "resets 1:10pm (America/New_York)"
  // "resets Dec 10, 1pm (America/New_York)"
  // "try again at 7:38 AM"
  // "try again at 19:45"
  const clockRegex =
    /\b(?:resets?|try again|available)\s+(?:at\s+|on\s+)?(?:([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?[,\s]+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?:\s*\(([A-Za-z_]+\/[A-Za-z0-9_+-]+)\)|\s+(UTC|GMT))?/i;
  const match = clockRegex.exec(text);
  if (!match) return null;

  const [, monthWord, dayStr, hourStr, minStr, ampmRaw, parenTz, shortTz] = match;
  let hour = Number.parseInt(hourStr, 10);
  const minute = minStr ? Number.parseInt(minStr, 10) : 0;
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute < 0 || minute > 59) {
    return null;
  }

  const ampm = ampmRaw?.toLowerCase();
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    if (ampm === "am") {
      if (hour === 12) hour = 0;
    } else if (ampm === "pm") {
      if (hour !== 12) hour += 12;
    }
  } else {
    // Require either minutes (e.g. 19:45) or am/pm so plain numbers aren't misread as hours.
    if (!minStr || hour < 0 || hour > 23) return null;
  }

  const systemTz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  let timeZone = systemTz;
  if (parenTz && isValidTimeZone(parenTz)) {
    timeZone = parenTz;
  } else if (shortTz) {
    timeZone = "UTC";
  }

  const refParts = getZonedWallParts(referenceMs, timeZone);

  if (monthWord && dayStr) {
    const month = MONTHS[monthWord.toLowerCase()];
    const day = Number.parseInt(dayStr, 10);
    if (!month || !Number.isFinite(day) || day < 1 || day > 31) return null;
    let year = refParts.year;
    let candidate = zonedWallTimeToEpochMs({
      year,
      month,
      day,
      hour,
      minute,
      second: 0,
      timeZone,
    });
    if (candidate < referenceMs - 30 * 86_400_000) {
      year += 1;
      candidate = zonedWallTimeToEpochMs({
        year,
        month,
        day,
        hour,
        minute,
        second: 0,
        timeZone,
      });
    }
    return candidate;
  }

  let candidate = zonedWallTimeToEpochMs({
    year: refParts.year,
    month: refParts.month,
    day: refParts.day,
    hour,
    minute,
    second: 0,
    timeZone,
  });

  if (candidate < referenceMs - 5 * 60_000) {
    const nextDay = addDaysWall(refParts.year, refParts.month, refParts.day, 1);
    candidate = zonedWallTimeToEpochMs({
      year: nextDay.year,
      month: nextDay.month,
      day: nextDay.day,
      hour,
      minute,
      second: 0,
      timeZone,
    });
  }

  return candidate;
}

export function parseResetTimeFromError(
  rawMessage: string,
  referenceMs: number,
): ResolvedResetTime | null {
  const text = normalizeLimitText(rawMessage);
  const isoMatch = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})\b/.exec(text);
  if (isoMatch) {
    const parsed = Date.parse(isoMatch[0]);
    if (Number.isFinite(parsed)) {
      return { resetsAtMs: parsed, source: "error_text" };
    }
  }

  const relativeMs = parseRelativeResetMs(text, referenceMs);
  if (relativeMs !== null) {
    return { resetsAtMs: relativeMs, source: "error_text" };
  }

  const clockMs = parseClockResetMs(text, referenceMs);
  if (clockMs !== null) {
    return { resetsAtMs: clockMs, source: "error_text" };
  }

  return null;
}

export async function resolveResetFromUsageApi(
  paseo: PaseoApi,
  provider: string,
  nowMs: number,
): Promise<ResolvedResetTime | null> {
  try {
    const usage = await paseo.providers.listUsage();
    const providerKey = provider.toLowerCase();
    const matching = usage.providers.filter((entry) => {
      if (entry.status !== "available") return false;
      const id = entry.providerId.toLowerCase();
      return id === providerKey || id.startsWith(providerKey) || providerKey.startsWith(id);
    });

    let latestExhaustedResetMs: number | null = null;
    for (const entry of matching) {
      for (const win of entry.windows) {
        if (!win.resetsAt) continue;
        const resetMs = Date.parse(win.resetsAt);
        if (!Number.isFinite(resetMs) || resetMs <= nowMs - 60_000) continue;
        const exhausted =
          (typeof win.usedPct === "number" && win.usedPct >= 99) ||
          (typeof win.remainingPct === "number" && win.remainingPct <= 1) ||
          win.tone === "danger";
        if (!exhausted) continue;
        if (latestExhaustedResetMs === null || resetMs > latestExhaustedResetMs) {
          latestExhaustedResetMs = resetMs;
        }
      }
    }

    if (latestExhaustedResetMs !== null) {
      return { resetsAtMs: latestExhaustedResetMs, source: "usage_api" };
    }
  } catch (error) {
    console.warn("[auto-continue] listUsage failed:", error);
  }
  return null;
}
