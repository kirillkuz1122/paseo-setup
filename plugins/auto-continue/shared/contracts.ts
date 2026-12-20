import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const LimitPhaseSchema = z.enum([
  "limit_hit",
  "waiting_for_reset",
  "sending_auto",
  "running_auto",
]);

export type LimitPhase = z.infer<typeof LimitPhaseSchema>;

export const ResetsSourceSchema = z.enum([
  "error_text",
  "usage_api",
  "backoff",
  "unknown",
]);

export type ResetsSource = z.infer<typeof ResetsSourceSchema>;

export const AgentLimitStateSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  provider: z.string(),
  agentTitle: z.string().nullable(),
  phase: LimitPhaseSchema,
  autoContinue: z.boolean(),
  errorMessage: z.string(),
  errorAt: z.string(),
  resetsAt: z.string().nullable(),
  resetsSource: ResetsSourceSchema,
  nextAttemptAt: z.string().nullable(),
  attemptCount: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  lastActionError: z.string().nullable(),
});

export type AgentLimitState = z.infer<typeof AgentLimitStateSchema>;

export const limitStatesSub = defineSubscription({
  name: "auto_continue.states",
  input: z.object({}),
  event: z.object({
    states: z.array(AgentLimitStateSchema),
  }),
});

export const armAutoContinueRpc = defineRpc({
  name: "auto_continue.arm",
  input: z.object({
    agentId: z.string(),
  }),
  output: z.object({
    state: AgentLimitStateSchema.nullable(),
  }),
});

export const cancelAutoContinueRpc = defineRpc({
  name: "auto_continue.cancel",
  input: z.object({
    agentId: z.string(),
    dismiss: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

export const continueNowRpc = defineRpc({
  name: "auto_continue.continue_now",
  input: z.object({
    agentId: z.string(),
    keepAuto: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string().optional(),
  }),
});
