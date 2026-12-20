import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const ClientCardSchema = z.object({
  client: z.string(),
  rate: z.number().nonnegative(),
  notes: z.string(),
});
export type ClientCard = z.infer<typeof ClientCardSchema>;

export const ActivityKindSchema = z.enum(["agent", "typing", "viewing", "manual"]);
export type ActivityKind = z.infer<typeof ActivityKindSchema>;

export const WorkspaceSummarySchema = z.object({
  workspaceId: z.string(),
  running: z.boolean(),
  /** What keeps the timer running right now. */
  sources: z.array(ActivityKindSchema),
  todayMs: z.number(),
  totalMs: z.number(),
  manual: z.boolean(),
  card: ClientCardSchema.nullable(),
});
export type WorkspaceSummary = z.infer<typeof WorkspaceSummarySchema>;

export const SessionSchema = z.object({
  start: z.number(),
  end: z.number(),
  kinds: z.array(ActivityKindSchema),
});
export type Session = z.infer<typeof SessionSchema>;

export const snapshotSub = defineSubscription({
  name: "work-timer.snapshot",
  input: z.object({}),
  event: z.object({ workspaces: z.array(WorkspaceSummarySchema), now: z.number() }),
});

export const pingRpc = defineRpc({
  name: "work-timer.ping",
  input: z.object({ workspaceId: z.string(), kind: z.enum(["typing", "viewing"]) }),
  output: z.object({ ok: z.boolean() }),
});

export const setCardRpc = defineRpc({
  name: "work-timer.set-card",
  input: z.object({ workspaceId: z.string(), card: ClientCardSchema }),
  output: z.object({ ok: z.boolean() }),
});

export const manualRpc = defineRpc({
  name: "work-timer.manual",
  input: z.object({ workspaceId: z.string(), on: z.boolean() }),
  output: z.object({ ok: z.boolean() }),
});

export const sessionsRpc = defineRpc({
  name: "work-timer.sessions",
  input: z.object({ workspaceId: z.string() }),
  output: z.object({ sessions: z.array(SessionSchema) }),
});

/** How long a typing/viewing ping keeps the timer running. */
export const ACTIVITY_WINDOW_MS = 2 * 60 * 1000;
