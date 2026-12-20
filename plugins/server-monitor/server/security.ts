import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { AlertSeverity, SecurityAlert, SecuritySnapshot } from "../shared/security";

const execFileAsync = promisify(execFile);

const PASEO_HOME = process.env.PASEO_HOME || path.join(os.homedir(), ".paseo");
const PUSH_TOKENS_PATH = path.join(PASEO_HOME, "push-tokens.json");
const SERVER_ID_PATH = path.join(PASEO_HOME, "server-id");
const SECURITY_STATE_PATH = path.join(PASEO_HOME, "server-monitor-security.json");
const QUBITE_DB_PATH = process.env.SITE_SECURITY_DB_PATH?.trim() || "";
const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

const POLL_INTERVAL_MS = 10_000;
const PUSH_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_ALERTS = 50;

const SUSPICIOUS_PATH_RE =
  /(\.env|\/env\b|%2e%2e|\.\.\/|phpinfo|_profiler|_environment|wp-login|wp-admin|xmlrpc|cgi-bin|telescope|\/debug\/|actuator|\/console\b|graphql|dockerfile|storage\/sessions|storage\/framework|v2\/keys|umbraco|\.git|\.ssh|phpmyadmin|adminer|etc\/passwd|__vite_rsc|userfiles|backoffice|\/panel\b|\/portal\b|\/server\/info)/i;

const SCANNER_UA_RE =
  /(cms-checker|censysinspect|internetmeasurement|nuclei|sqlmap|nikto|masscan|zgrab|nmap|dirbuster|gobuster|ffuf|wpscan|acunetix|nessus|python-requests|go-http-client|curl\/|wget\/|msie\s*[6789]\.0|mozillasearchcraft|headlesschrome)/i;

const IGNORED_IPS = new Set(["127.0.0.1", "::1", "localhost"]);

interface PersistedSecurityState {
  lastVisitId: number;
  lastAuditId: number;
  lastProxyEventId: number;
  lastWtmpMarker: string | null;
  unacknowledgedCount: number;
  lastPushAt: string | null;
  lastPushError: string | null;
  cooldowns: Record<string, number>;
  alerts: SecurityAlert[];
}

interface PushTokenInfo {
  tokens: string[];
  expiresAt: string | null;
}

interface ProbeRawOutput {
  maxVisitId: number;
  maxAuditId: number;
  maxProxyEventId: number;
  newVisits: Array<{
    id: number;
    path: string;
    ip: string;
    ua: string;
    createdAt: string;
  }>;
  newAudit: Array<{
    id: number;
    action: string;
    summary: string;
    createdAt: string;
  }>;
  newProxyEvents: Array<{
    id: number;
    action: string;
    severity: string;
    ip: string;
    ua: string;
    createdAt: string;
  }>;
  challengeAbuse: Array<{
    email: string;
    purpose: string;
    attempts: number;
    createdAt: string;
  }>;
  visits24h: Array<{
    ip: string;
    hits: number;
    distinctPaths: number;
    firstSeenAt: string;
    lastSeenAt: string;
    pathsSample: string[];
    uaSample: string | null;
  }>;
  blockedIps: Array<{
    ip: string;
    reason: string;
    notes: string;
    createdAt: string;
    expiresAt: string | null;
  }>;
}

const PYTHON_PROBE_SCRIPT = `
import json, sqlite3, sys

db_path = sys.argv[1]
last_visit_id = int(sys.argv[2])
last_audit_id = int(sys.argv[3])
last_proxy_id = int(sys.argv[4])

conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5.0)
cur = conn.cursor()

max_visit_id = cur.execute("SELECT COALESCE(MAX(id), 0) FROM site_visits").fetchone()[0]
max_audit_id = cur.execute("SELECT COALESCE(MAX(id), 0) FROM audit_log").fetchone()[0]
max_proxy_id = cur.execute("SELECT COALESCE(MAX(id), 0) FROM proxy_events").fetchone()[0]

new_visits = []
if last_visit_id > 0:
    rows = cur.execute(
        "SELECT id, path, COALESCE(ip_address, ''), COALESCE(user_agent, ''), created_at FROM site_visits WHERE id > ? ORDER BY id ASC LIMIT 500",
        (last_visit_id,),
    ).fetchall()
    new_visits = [{"id": r[0], "path": r[1], "ip": r[2], "ua": r[3], "createdAt": r[4]} for r in rows]

new_audit = []
if last_audit_id > 0:
    rows = cur.execute(
        "SELECT id, action, summary, created_at FROM audit_log WHERE id > ? ORDER BY id ASC LIMIT 100",
        (last_audit_id,),
    ).fetchall()
    new_audit = [{"id": r[0], "action": r[1], "summary": r[2], "createdAt": r[3]} for r in rows]

new_proxy = []
if last_proxy_id > 0:
    rows = cur.execute(
        "SELECT id, action, severity, COALESCE(ip_address, ''), COALESCE(user_agent, ''), created_at FROM proxy_events WHERE id > ? ORDER BY id ASC LIMIT 100",
        (last_proxy_id,),
    ).fetchall()
    new_proxy = [{"id": r[0], "action": r[1], "severity": r[2], "ip": r[3], "ua": r[4], "createdAt": r[5]} for r in rows]

challenge_rows = cur.execute(
    "SELECT email, purpose, attempts, created_at FROM auth_challenges WHERE attempts >= 3 AND created_at >= datetime('now', '-1 hour') ORDER BY id DESC LIMIT 10"
).fetchall()
challenge_abuse = [{"email": r[0], "purpose": r[1], "attempts": r[2], "createdAt": r[3]} for r in challenge_rows]

ip_rows = cur.execute(
    """
    SELECT ip_address, COUNT(*) as hits, COUNT(DISTINCT path) as distinct_paths,
           MIN(created_at), MAX(created_at),
           GROUP_CONCAT(DISTINCT path) as paths,
           MAX(user_agent) as ua
    FROM site_visits
    WHERE ip_address IS NOT NULL AND ip_address != '' AND ip_address != '127.0.0.1'
      AND created_at >= datetime('now', '-24 hours')
    GROUP BY ip_address
    ORDER BY hits DESC
    LIMIT 40
    """
).fetchall()

visits_24h = []
for r in ip_rows:
    raw_paths = (r[5] or "").split(",")
    visits_24h.append({
        "ip": r[0],
        "hits": r[1],
        "distinctPaths": r[2],
        "firstSeenAt": r[3],
        "lastSeenAt": r[4],
        "pathsSample": [p for p in raw_paths if p][:8],
        "uaSample": r[6] or None,
    })

blocked_rows = cur.execute(
    "SELECT ip_address, reason, notes, created_at, expires_at FROM ip_blocklist ORDER BY id DESC LIMIT 100"
).fetchall()
blocked_ips = [
    {"ip": r[0], "reason": r[1], "notes": r[2], "createdAt": r[3], "expiresAt": r[4]}
    for r in blocked_rows
]

print(json.dumps({
    "maxVisitId": max_visit_id,
    "maxAuditId": max_audit_id,
    "maxProxyEventId": max_proxy_id,
    "newVisits": new_visits,
    "newAudit": new_audit,
    "newProxyEvents": new_proxy,
    "challengeAbuse": challenge_abuse,
    "visits24h": visits_24h,
    "blockedIps": blocked_ips,
}))
`;

const PYTHON_BLOCK_SCRIPT = `
import sqlite3, sys
from datetime import datetime, timezone

db_path, ip, action, reason = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
conn = sqlite3.connect(db_path, timeout=5.0)
cur = conn.cursor()
if action == "block":
    existing = cur.execute("SELECT id FROM ip_blocklist WHERE ip_address = ?", (ip,)).fetchone()
    if existing:
        cur.execute(
            "UPDATE ip_blocklist SET reason = ?, notes = ?, updated_at = ?, expires_at = NULL WHERE ip_address = ?",
            (reason, "Blocked from Paseo Server Monitor", now_iso, ip),
        )
    else:
        cur.execute(
            "INSERT INTO ip_blocklist (ip_address, reason, notes, blocked_by_user_id, created_at, updated_at, expires_at) VALUES (?, ?, ?, NULL, ?, ?, NULL)",
            (ip, reason, "Blocked from Paseo Server Monitor", now_iso, now_iso),
        )
else:
    cur.execute("DELETE FROM ip_blocklist WHERE ip_address = ?", (ip,))
conn.commit()
`;

function severityRank(level: AlertSeverity): number {
  switch (level) {
    case "critical":
      return 4;
    case "high":
      return 3;
    case "warning":
      return 2;
    case "info":
      return 1;
  }
}

function classifyIpActivity(input: {
  ip: string;
  hits: number;
  distinctPaths: number;
  paths: string[];
  ua: string | null;
}): { suspicious: boolean; severity: AlertSeverity; reasons: string[] } {
  const reasons: string[] = [];
  let severity: AlertSeverity = "info";

  const upgrade = (next: AlertSeverity) => {
    if (severityRank(next) > severityRank(severity)) {
      severity = next;
    }
  };

  const suspPaths = input.paths.filter((p) => SUSPICIOUS_PATH_RE.test(p));
  if (suspPaths.length > 0) {
    reasons.push(`Probe paths (${suspPaths.slice(0, 3).join(", ")})`);
    upgrade(suspPaths.length >= 3 ? "critical" : "high");
  }

  if (input.distinctPaths >= 8) {
    reasons.push(`Scanner sweep (${input.distinctPaths} paths)`);
    upgrade("critical");
  } else if (input.distinctPaths >= 5 && input.hits >= 8) {
    reasons.push(`Multi-path scan (${input.distinctPaths} paths)`);
    upgrade("high");
  }

  if (input.hits >= 40) {
    reasons.push(`High request burst (${input.hits} hits)`);
    upgrade("critical");
  } else if (input.hits >= 15) {
    reasons.push(`Request burst (${input.hits} hits)`);
    upgrade("high");
  } else if (input.hits >= 10 && input.paths.some((p) => p === "/auth")) {
    reasons.push(`/auth burst (${input.hits} hits)`);
    upgrade("warning");
  }

  if (input.ua && SCANNER_UA_RE.test(input.ua)) {
    reasons.push("Scanner/bot User-Agent");
    upgrade(suspPaths.length > 0 || input.hits >= 10 ? "high" : "warning");
  }

  return {
    suspicious: reasons.length > 0,
    severity,
    reasons,
  };
}

function isLocalOrEmptyIp(ip: string): boolean {
  const trimmed = ip.trim();
  return !trimmed || IGNORED_IPS.has(trimmed) || trimmed.startsWith("127.");
}

async function readServerId(): Promise<string | null> {
  try {
    const raw = await readFile(SERVER_ID_PATH, "utf8");
    return raw.trim() || null;
  } catch {
    return null;
  }
}

async function readActivePushTokens(): Promise<PushTokenInfo> {
  try {
    const raw = await readFile(PUSH_TOKENS_PATH, "utf8");
    const parsed = JSON.parse(raw) as {
      subscriptions?: Array<{ token?: string; expiresAt?: string }>;
    };
    const now = Date.now();
    const valid = (parsed.subscriptions ?? []).filter((sub) => {
      if (!sub.token || typeof sub.token !== "string") return false;
      if (!sub.expiresAt) return true;
      const exp = Date.parse(sub.expiresAt);
      return Number.isFinite(exp) ? exp > now : true;
    });
    const tokens = valid.map((item) => item.token as string);
    const latestExpiry =
      valid
        .map((item) => item.expiresAt ?? null)
        .filter((x): x is string => Boolean(x))
        .sort()
        .at(-1) ?? null;
    return { tokens, expiresAt: latestExpiry };
  } catch {
    return { tokens: [], expiresAt: null };
  }
}

async function sendExpoPush(params: {
  title: string;
  body: string;
  data?: Record<string, unknown>;
}): Promise<{ ok: boolean; tokensCount: number; error: string | null }> {
  const { tokens } = await readActivePushTokens();
  if (tokens.length === 0) {
    return { ok: false, tokensCount: 0, error: "No active Expo push tokens in ~/.paseo/push-tokens.json" };
  }
  const serverId = await readServerId();
  const messages = tokens.map((token) => ({
    to: token,
    title: params.title,
    body: params.body,
    data: {
      ...(serverId ? { serverId } : {}),
      source: "server-monitor-security",
      ...(params.data ?? {}),
    },
    sound: "default",
    priority: "high",
  }));

  try {
    const response = await fetch(EXPO_PUSH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(messages),
    });
    if (!response.ok) {
      return {
        ok: false,
        tokensCount: tokens.length,
        error: `Expo push HTTP ${response.status} ${response.statusText}`,
      };
    }
    const payload = (await response.json()) as {
      data?: Array<{ status?: string; message?: string }>;
    };
    const failed = (payload.data ?? []).find((ticket) => ticket.status === "error");
    if (failed) {
      return {
        ok: false,
        tokensCount: tokens.length,
        error: failed.message ?? "Expo push ticket error",
      };
    }
    return { ok: true, tokensCount: tokens.length, error: null };
  } catch (error) {
    return {
      ok: false,
      tokensCount: tokens.length,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function readActiveSocketIps(): Promise<Array<{ ip: string; connections: number; ports: number[] }>> {
  try {
    const { stdout } = await execFileAsync("ss", ["-tnH"], {
      timeout: 3000,
      maxBuffer: 512 * 1024,
    });
    const map = new Map<string, { count: number; ports: Set<number> }>();
    for (const line of stdout.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+/);
      if (parts.length < 5) continue;
      const localAddr = parts[3] ?? "";
      const peerAddr = parts[4] ?? "";
      const localPortMatch = /:(\d+)$/.exec(localAddr);
      if (!localPortMatch) continue;
      const localPort = Number.parseInt(localPortMatch[1], 10);
      if (localPort !== 443 && localPort !== 80 && localPort !== 22) continue;

      const peerIp = peerAddr
        .replace(/:\d+$/, "")
        .replace(/^\[|\]$/g, "")
        .replace(/^::ffff:/, "");
      if (isLocalOrEmptyIp(peerIp)) continue;
      const entry = map.get(peerIp) ?? { count: 0, ports: new Set<number>() };
      entry.count += 1;
      entry.ports.add(localPort);
      map.set(peerIp, entry);
    }

    return Array.from(map.entries())
      .map(([ip, info]) => ({
        ip,
        connections: info.count,
        ports: Array.from(info.ports).sort((a, b) => a - b),
      }))
      .sort((a, b) => b.connections - a.connections)
      .slice(0, 15);
  } catch {
    return [];
  }
}

async function readLatestSshLogin(): Promise<{ marker: string; user: string; ip: string; line: string } | null> {
  try {
    const { stdout } = await execFileAsync("last", ["-n", "5", "-i", "-F"], {
      timeout: 3000,
      maxBuffer: 128 * 1024,
    });
    for (const rawLine of stdout.split("\n")) {
      const line = rawLine.trim();
      if (!line || line.startsWith("wtmp begins") || line.startsWith("reboot")) continue;
      const parts = line.split(/\s+/);
      if (parts.length < 4) continue;
      const user = parts[0] ?? "unknown";
      const ip = parts[2] ?? "";
      if (!ip || ip === "0.0.0.0" || isLocalOrEmptyIp(ip)) continue;
      return { marker: line, user, ip, line };
    }
    return null;
  } catch {
    return null;
  }
}

function defaultState(): PersistedSecurityState {
  return {
    lastVisitId: 0,
    lastAuditId: 0,
    lastProxyEventId: 0,
    lastWtmpMarker: null,
    unacknowledgedCount: 0,
    lastPushAt: null,
    lastPushError: null,
    cooldowns: {},
    alerts: [],
  };
}

export class SecurityMonitorService {
  private state: PersistedSecurityState = defaultState();
  private stateLoaded = false;
  private scanning = false;
  private timer: NodeJS.Timeout | null = null;
  private listeners = new Set<(snapshot: SecuritySnapshot) => void>();
  private lastSnapshot: SecuritySnapshot | null = null;

  private async ensureStateLoaded(): Promise<void> {
    if (this.stateLoaded) return;
    this.stateLoaded = true;
    try {
      if (existsSync(SECURITY_STATE_PATH)) {
        const raw = await readFile(SECURITY_STATE_PATH, "utf8");
        const parsed = JSON.parse(raw) as Partial<PersistedSecurityState>;
        this.state = {
          ...defaultState(),
          ...parsed,
          cooldowns: parsed.cooldowns ?? {},
          alerts: Array.isArray(parsed.alerts) ? parsed.alerts.slice(0, MAX_ALERTS) : [],
        };
      }
    } catch {
      this.state = defaultState();
    }
  }

  private async saveState(): Promise<void> {
    try {
      await mkdir(path.dirname(SECURITY_STATE_PATH), { recursive: true });
      const now = Date.now();
      for (const [key, expiresAt] of Object.entries(this.state.cooldowns)) {
        if (expiresAt <= now) {
          delete this.state.cooldowns[key];
        }
      }
      await writeFile(SECURITY_STATE_PATH, JSON.stringify(this.state, null, 2), "utf8");
    } catch (error) {
      console.error("[server-monitor] Failed to persist security state:", error);
    }
  }

  private notifyListeners(snapshot: SecuritySnapshot): void {
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // Ignore subscriber callback errors.
      }
    }
  }

  subscribe(listener: (snapshot: SecuritySnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  start(): void {
    if (this.timer) return;
    void this.scan(true).catch((err) => {
      console.error("[server-monitor] Initial security scan failed:", err);
    });
    this.timer = setInterval(() => {
      void this.scan(true).catch((err) => {
        console.error("[server-monitor] Periodic security scan failed:", err);
      });
    }, POLL_INTERVAL_MS);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.listeners.clear();
  }

  private async queryQubiteDb(): Promise<ProbeRawOutput | null> {
    if (!existsSync(QUBITE_DB_PATH)) return null;
    try {
      const { stdout } = await execFileAsync(
        "python3",
        [
          "-c",
          PYTHON_PROBE_SCRIPT,
          QUBITE_DB_PATH,
          String(this.state.lastVisitId),
          String(this.state.lastAuditId),
          String(this.state.lastProxyEventId),
        ],
        { timeout: 5000, maxBuffer: 2 * 1024 * 1024 },
      );
      return JSON.parse(stdout) as ProbeRawOutput;
    } catch (error) {
      console.error("[server-monitor] SQLite probe error:", error);
      return null;
    }
  }

  private async maybeSendAlert(
    alert: Omit<SecurityAlert, "pushSent">,
    cooldownKey: string,
    notifyPush: boolean,
  ): Promise<void> {
    const now = Date.now();
    const cooldownUntil = this.state.cooldowns[cooldownKey] ?? 0;
    if (cooldownUntil > now) {
      return;
    }
    this.state.cooldowns[cooldownKey] = now + PUSH_COOLDOWN_MS;

    let pushSent = false;
    if (notifyPush) {
      const pushRes = await sendExpoPush({
        title: `🚨 ${alert.title}`,
        body: `${alert.ip ? `${alert.ip} · ` : ""}${alert.summary}`,
        data: { alertId: alert.id, ip: alert.ip, source: alert.source, severity: alert.severity },
      });
      pushSent = pushRes.ok;
      if (pushRes.ok) {
        this.state.lastPushAt = new Date().toISOString();
        this.state.lastPushError = null;
      } else if (pushRes.error) {
        this.state.lastPushError = pushRes.error;
      }
    }

    this.state.alerts = [{ ...alert, pushSent }, ...this.state.alerts].slice(0, MAX_ALERTS);
    this.state.unacknowledgedCount += 1;
  }

  async scan(notifyPush = true): Promise<SecuritySnapshot> {
    await this.ensureStateLoaded();
    if (this.scanning && this.lastSnapshot) {
      return this.lastSnapshot;
    }
    this.scanning = true;

    try {
      const [probe, activeSockets, latestSsh, pushInfo] = await Promise.all([
        this.queryQubiteDb(),
        readActiveSocketIps(),
        readLatestSshLogin(),
        readActivePushTokens(),
      ]);

      const blockedSet = new Set((probe?.blockedIps ?? []).map((b) => b.ip));
      let stateChanged = false;
      const previousAlertCount = this.state.alerts.length;

      if (probe) {
        if (this.state.lastVisitId === 0) {
          // First run: seed recent 24h top threats into alert history without spamming old pushes.
          this.state.lastVisitId = probe.maxVisitId;
          this.state.lastAuditId = probe.maxAuditId;
          this.state.lastProxyEventId = probe.maxProxyEventId;

          if (this.state.alerts.length === 0) {
            for (const row of probe.visits24h) {
              const verdict = classifyIpActivity({
                ip: row.ip,
                hits: row.hits,
                distinctPaths: row.distinctPaths,
                paths: row.pathsSample,
                ua: row.uaSample,
              });
              if (!verdict.suspicious) continue;
              this.state.alerts.push({
                id: `seed-${row.ip}-${Date.now()}`,
                createdAt: row.lastSeenAt,
                severity: verdict.severity,
                source: "site_visits",
                ip: row.ip,
                title: verdict.reasons[0] ?? "Suspicious activity",
                summary: `${row.hits} hits across ${row.distinctPaths} path(s): ${verdict.reasons.join("; ")}`,
                count: row.hits,
                samplePaths: row.pathsSample.slice(0, 5),
                userAgent: row.uaSample,
                pushSent: false,
                blocked: blockedSet.has(row.ip),
              });
              if (this.state.alerts.length >= 12) break;
            }
          }
          stateChanged = true;
        } else {
          // Process incremental new visits since lastVisitId
          if (probe.newVisits.length > 0) {
            const byIp = new Map<
              string,
              { hits: number; paths: Set<string>; ua: string | null; latestAt: string }
            >();
            for (const v of probe.newVisits) {
              if (isLocalOrEmptyIp(v.ip)) continue;
              const entry = byIp.get(v.ip) ?? {
                hits: 0,
                paths: new Set<string>(),
                ua: v.ua || null,
                latestAt: v.createdAt,
              };
              entry.hits += 1;
              entry.paths.add(v.path);
              if (v.ua) entry.ua = v.ua;
              entry.latestAt = v.createdAt;
              byIp.set(v.ip, entry);
            }

            for (const [ip, info] of byIp.entries()) {
              const pathsList = Array.from(info.paths);
              const verdict = classifyIpActivity({
                ip,
                hits: info.hits,
                distinctPaths: pathsList.length,
                paths: pathsList,
                ua: info.ua,
              });
              if (!verdict.suspicious) continue;
              await this.maybeSendAlert(
                {
                  id: `visit-${ip}-${Date.now()}`,
                  createdAt: info.latestAt,
                  severity: verdict.severity,
                  source: "site_visits",
                  ip,
                  title: verdict.reasons[0] ?? "Suspicious web traffic",
                  summary: `${info.hits} req(s), ${pathsList.length} path(s): ${verdict.reasons.join("; ")}`,
                  count: info.hits,
                  samplePaths: pathsList.slice(0, 5),
                  userAgent: info.ua,
                  blocked: blockedSet.has(ip),
                },
                `visit:${ip}:${verdict.severity}`,
                notifyPush,
              );
            }
          }

          // Process new proxy_events with warning/error severity
          for (const ev of probe.newProxyEvents) {
            if (ev.severity === "info") continue;
            await this.maybeSendAlert(
              {
                id: `proxy-${ev.id}`,
                createdAt: ev.createdAt,
                severity: ev.severity === "critical" ? "critical" : "high",
                source: "proxy_events",
                ip: ev.ip || "unknown",
                title: `Proxy event: ${ev.action}`,
                summary: `Severity ${ev.severity} on ${ev.action}`,
                count: 1,
                samplePaths: [],
                userAgent: ev.ua || null,
                blocked: ev.ip ? blockedSet.has(ev.ip) : false,
              },
              `proxy:${ev.ip}:${ev.action}`,
              notifyPush,
            );
          }

          // Process critical audit_log entries
          for (const item of probe.newAudit) {
            if (
              !item.action.includes("block") &&
              !item.action.includes("role") &&
              !item.action.includes("delete") &&
              !item.action.includes("setting") &&
              !item.action.includes("error")
            ) {
              continue;
            }
            await this.maybeSendAlert(
              {
                id: `audit-${item.id}`,
                createdAt: item.createdAt,
                severity: item.action.includes("error") ? "warning" : "high",
                source: "audit_log",
                ip: "",
                title: `Audit: ${item.action}`,
                summary: item.summary,
                count: 1,
                samplePaths: [],
                userAgent: null,
                blocked: false,
              },
              `audit:${item.action}:${item.id}`,
              notifyPush,
            );
          }

          if (
            probe.maxVisitId !== this.state.lastVisitId ||
            probe.maxAuditId !== this.state.lastAuditId ||
            probe.maxProxyEventId !== this.state.lastProxyEventId
          ) {
            this.state.lastVisitId = probe.maxVisitId;
            this.state.lastAuditId = probe.maxAuditId;
            this.state.lastProxyEventId = probe.maxProxyEventId;
            stateChanged = true;
          }
        }

        // Check auth_challenges abuse
        for (const ch of probe.challengeAbuse) {
          await this.maybeSendAlert(
            {
              id: `challenge-${ch.email}-${ch.attempts}`,
              createdAt: ch.createdAt,
              severity: ch.attempts >= 5 ? "high" : "warning",
              source: "auth_challenges",
              ip: "",
              title: `Auth challenge abuse (${ch.purpose})`,
              summary: `${ch.attempts} failed verification attempts for ${ch.email}`,
              count: ch.attempts,
              samplePaths: [],
              userAgent: null,
              blocked: false,
            },
            `challenge:${ch.email}:${ch.purpose}`,
            notifyPush,
          );
        }
      }

      // Check active TCP socket flood (>= 12 simultaneous connections from one IP)
      for (const sock of activeSockets) {
        if (sock.connections >= 12) {
          await this.maybeSendAlert(
            {
              id: `tcp-${sock.ip}-${Date.now()}`,
              createdAt: new Date().toISOString(),
              severity: sock.connections >= 25 ? "critical" : "high",
              source: "tcp_sockets",
              ip: sock.ip,
              title: `Connection flood (${sock.connections} sockets)`,
              summary: `${sock.connections} active TCP connections on port(s) ${sock.ports.join(", ")}`,
              count: sock.connections,
              samplePaths: [],
              userAgent: null,
              blocked: blockedSet.has(sock.ip),
            },
            `tcp:${sock.ip}`,
            notifyPush,
          );
          stateChanged = true;
        }
      }

      // Check new SSH logins via wtmp
      if (latestSsh) {
        if (this.state.lastWtmpMarker === null) {
          this.state.lastWtmpMarker = latestSsh.marker;
          stateChanged = true;
        } else if (this.state.lastWtmpMarker !== latestSsh.marker) {
          this.state.lastWtmpMarker = latestSsh.marker;
          await this.maybeSendAlert(
            {
              id: `ssh-${Date.now()}`,
              createdAt: new Date().toISOString(),
              severity: "high",
              source: "ssh_wtmp",
              ip: latestSsh.ip,
              title: `New SSH login (${latestSsh.user})`,
              summary: latestSsh.line,
              count: 1,
              samplePaths: [],
              userAgent: null,
              blocked: blockedSet.has(latestSsh.ip),
            },
            `ssh:${latestSsh.ip}:${latestSsh.user}`,
            notifyPush,
          );
          stateChanged = true;
        }
      }

      // Refresh blocked flags on stored alerts
      for (const alert of this.state.alerts) {
        alert.blocked = Boolean(alert.ip && blockedSet.has(alert.ip));
      }

      if (stateChanged || this.state.alerts.length !== previousAlertCount) {
        await this.saveState();
      }

      const suspiciousIps24h = (probe?.visits24h ?? [])
        .map((row) => {
          const verdict = classifyIpActivity({
            ip: row.ip,
            hits: row.hits,
            distinctPaths: row.distinctPaths,
            paths: row.pathsSample,
            ua: row.uaSample,
          });
          return {
            row,
            verdict,
          };
        })
        .filter(({ verdict }) => verdict.suspicious)
        .map(({ row, verdict }) => ({
          ip: row.ip,
          hits24h: row.hits,
          distinctPaths24h: row.distinctPaths,
          lastSeenAt: row.lastSeenAt,
          firstSeenAt: row.firstSeenAt,
          severity: verdict.severity,
          reasons: verdict.reasons,
          samplePaths: row.pathsSample.slice(0, 6),
          userAgent: row.uaSample,
          blocked: blockedSet.has(row.ip),
        }));

      const snapshot: SecuritySnapshot = {
        checkedAt: new Date().toISOString(),
        monitorActive: this.timer !== null,
        pollIntervalMs: POLL_INTERVAL_MS,
        pushTokensCount: pushInfo.tokens.length,
        pushTokenExpiresAt: pushInfo.expiresAt,
        lastPushAt: this.state.lastPushAt,
        lastPushError: this.state.lastPushError,
        unacknowledgedCount: this.state.unacknowledgedCount,
        alerts: this.state.alerts,
        suspiciousIps24h,
        activeConnections: activeSockets,
        blockedIps: probe?.blockedIps ?? [],
        coverageNote:
          "Monitoring qubite-auth/platform SQLite (site_visits, audit_log, auth_challenges, proxy_events, ip_blocklist), live TCP sockets (:443/:80/:22), and SSH wtmp. Caddy/qubite-serve system journals require root/adm access.",
      };

      this.lastSnapshot = snapshot;
      this.notifyListeners(snapshot);
      return snapshot;
    } finally {
      this.scanning = false;
    }
  }

  async getSnapshot(): Promise<SecuritySnapshot> {
    if (this.lastSnapshot) return this.lastSnapshot;
    return this.scan(false);
  }

  async acknowledgeAll(): Promise<SecuritySnapshot> {
    await this.ensureStateLoaded();
    this.state.unacknowledgedCount = 0;
    await this.saveState();
    return this.scan(false);
  }

  async toggleIpBlock(ip: string, block: boolean, reason = "manual_paseo_block"): Promise<SecuritySnapshot> {
    const cleanIp = ip.trim();
    if (!cleanIp || isLocalOrEmptyIp(cleanIp) || !QUBITE_DB_PATH || !existsSync(QUBITE_DB_PATH)) {
      return this.getSnapshot();
    }
    await execFileAsync(
      "python3",
      [
        "-c",
        PYTHON_BLOCK_SCRIPT,
        QUBITE_DB_PATH,
        cleanIp,
        block ? "block" : "unblock",
        reason,
      ],
      { timeout: 5000 },
    );
    return this.scan(false);
  }

  async sendTestPush(): Promise<{ ok: boolean; tokensCount: number; message: string }> {
    await this.ensureStateLoaded();
    const res = await sendExpoPush({
      title: "🛡️ Paseo Security Monitor",
      body: "Тестовый алерт: push-уведомления о подозрительных IP работают.",
      data: { test: true },
    });
    if (res.ok) {
      this.state.lastPushAt = new Date().toISOString();
      this.state.lastPushError = null;
      this.state.alerts = [
        {
          id: `test-${Date.now()}`,
          createdAt: new Date().toISOString(),
          severity: "info" as const,
          source: "test" as const,
          ip: "",
          title: "Тестовое push-уведомление отправлено",
          summary: `Доставлено в Expo Push (${res.tokensCount} токен)`,
          count: 1,
          samplePaths: [],
          userAgent: null,
          pushSent: true,
          blocked: false,
        },
        ...this.state.alerts,
      ].slice(0, MAX_ALERTS);
      await this.saveState();
      void this.scan(false);
      return {
        ok: true,
        tokensCount: res.tokensCount,
        message: `Push отправлен в Paseo (${res.tokensCount} устр.)`,
      };
    }

    this.state.lastPushError = res.error ?? "Unknown push error";
    await this.saveState();
    return {
      ok: false,
      tokensCount: res.tokensCount,
      message: res.error ?? "Не удалось отправить push",
    };
  }
}
