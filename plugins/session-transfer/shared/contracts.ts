import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const TargetProfileSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  providerLabel: z.string(),
  model: z.string(),
  modeId: z.string().nullable(),
  thinkingOptionId: z.string().nullable(),
});
export type TargetProfile = z.infer<typeof TargetProfileSchema>;

export const TransferInfoSchema = z.object({
  agentId: z.string(),
  workspaceId: z.string(),
  title: z.string(),
  provider: z.string(),
  model: z.string(),
  messageCount: z.number(),
  profiles: z.array(TargetProfileSchema),
});
export type TransferInfo = z.infer<typeof TransferInfoSchema>;

export const getTransferInfoRpc = defineRpc({
  name: "session_transfer.get_info",
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: TransferInfoSchema,
});

export const TransferModeSchema = z.enum(["smart", "raw"]);
export type TransferMode = z.infer<typeof TransferModeSchema>;

export const transferSessionRpc = defineRpc({
  name: "session_transfer.transfer",
  input: z.object({
    agentId: z.string().min(1),
    targetProfileId: z.string().min(1),
    mode: TransferModeSchema.default("smart"),
    note: z.string().default(""),
    archiveOld: z.boolean().default(false),
    sendImmediately: z.boolean().default(true),
  }),
  output: z.object({
    ok: z.boolean(),
    newAgentId: z.string(),
    newTitle: z.string(),
    targetLabel: z.string(),
    transcriptPath: z.string(),
    message: z.string(),
  }),
});
