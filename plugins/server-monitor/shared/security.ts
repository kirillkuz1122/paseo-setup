import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const AlertSeveritySchema = z.enum(["info", "warning", "high", "critical"]);

export const SecurityAlertSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  severity: AlertSeveritySchema,
  source: z.enum(["site_visits", "auth_challenges", "audit_log", "proxy_events", "tcp_sockets", "ssh_wtmp", "test"]),
  ip: z.string(),
  title: z.string(),
  summary: z.string(),
  count: z.number(),
  samplePaths: z.array(z.string()),
  userAgent: z.string().nullable(),
  pushSent: z.boolean(),
  blocked: z.boolean(),
});

export const SuspiciousIpSummarySchema = z.object({
  ip: z.string(),
  hits24h: z.number(),
  distinctPaths24h: z.number(),
  lastSeenAt: z.string(),
  firstSeenAt: z.string(),
  severity: AlertSeveritySchema,
  reasons: z.array(z.string()),
  samplePaths: z.array(z.string()),
  userAgent: z.string().nullable(),
  blocked: z.boolean(),
});

export const ActiveSocketIpSchema = z.object({
  ip: z.string(),
  connections: z.number(),
  ports: z.array(z.number()),
});

export const BlockedIpEntrySchema = z.object({
  ip: z.string(),
  reason: z.string(),
  notes: z.string(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
});

export const SecuritySnapshotSchema = z.object({
  checkedAt: z.string(),
  monitorActive: z.boolean(),
  pollIntervalMs: z.number(),
  pushTokensCount: z.number(),
  pushTokenExpiresAt: z.string().nullable(),
  lastPushAt: z.string().nullable(),
  lastPushError: z.string().nullable(),
  unacknowledgedCount: z.number(),
  alerts: z.array(SecurityAlertSchema),
  suspiciousIps24h: z.array(SuspiciousIpSummarySchema),
  activeConnections: z.array(ActiveSocketIpSchema),
  blockedIps: z.array(BlockedIpEntrySchema),
  coverageNote: z.string(),
});

export type AlertSeverity = z.infer<typeof AlertSeveritySchema>;
export type SecurityAlert = z.infer<typeof SecurityAlertSchema>;
export type SuspiciousIpSummary = z.infer<typeof SuspiciousIpSummarySchema>;
export type SecuritySnapshot = z.infer<typeof SecuritySnapshotSchema>;

export const getSecuritySnapshotRpc = defineRpc({
  name: "server_monitor.get_security",
  input: z.object({}),
  output: SecuritySnapshotSchema,
});

export const runSecurityScanRpc = defineRpc({
  name: "server_monitor.run_security_scan",
  input: z.object({
    notifyPush: z.boolean().optional(),
  }),
  output: SecuritySnapshotSchema,
});

export const sendTestPushRpc = defineRpc({
  name: "server_monitor.send_test_push",
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    tokensCount: z.number(),
    message: z.string(),
  }),
});

export const ackSecurityAlertsRpc = defineRpc({
  name: "server_monitor.ack_security_alerts",
  input: z.object({}),
  output: SecuritySnapshotSchema,
});

export const toggleIpBlockRpc = defineRpc({
  name: "server_monitor.toggle_ip_block",
  input: z.object({
    ip: z.string(),
    block: z.boolean(),
    reason: z.string().optional(),
  }),
  output: SecuritySnapshotSchema,
});

export const streamSecurityAlerts = defineSubscription({
  name: "server_monitor.stream_security",
  input: z.object({}),
  event: SecuritySnapshotSchema,
});
