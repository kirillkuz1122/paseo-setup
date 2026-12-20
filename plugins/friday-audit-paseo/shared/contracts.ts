import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const AuditItemSchema = z.object({
  id: z.string(),
  category: z.string().default("Общее"),
  title: z.string(),
  why: z.string().default(""),
  impact: z.string().default("medium"),
  risk: z.string().default("low"),
  apply_prompt: z.string().default(""),
});
export type AuditItem = z.infer<typeof AuditItemSchema>;

export const AuditReportSchema = z.object({
  id: z.string(),
  date: z.string(),
  model: z.string().default("deepseek-v4.1-flash"),
  summary: z.string().default(""),
  items: z.array(AuditItemSchema).default([]),
  applied_ids: z.array(z.string()).default([]),
});
export type AuditReport = z.infer<typeof AuditReportSchema>;

export const AuditJobSchema = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  status: z.enum(["running", "done", "failed"]),
  startedAt: z.number(),
  output: z.string(),
});
export type AuditJob = z.infer<typeof AuditJobSchema>;

export const AuditStateSchema = z.object({
  reports: z.array(AuditReportSchema),
  jobs: z.array(AuditJobSchema),
  pendingCount: z.number(),
});
export type AuditState = z.infer<typeof AuditStateSchema>;

export const stateSub = defineSubscription({
  name: "friday-audit.state",
  input: z.object({}),
  event: AuditStateSchema,
});

export const runAuditRpc = defineRpc({
  name: "friday-audit.run",
  input: z.object({}),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

export const applyCartRpc = defineRpc({
  name: "friday-audit.apply",
  input: z.object({
    reportId: z.string().min(1),
    itemIds: z.array(z.string().min(1)).min(1),
  }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});
