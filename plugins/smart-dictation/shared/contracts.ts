import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const SmartActionSchema = z.enum([
  "replace",
  "append",
  "clear",
  "improve",
  "noop",
]);

export type SmartAction = z.infer<typeof SmartActionSchema>;

export const SmartHistoryEntrySchema = z.object({
  id: z.string(),
  agentId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  rawText: z.string(),
  finalText: z.string(),
  previousPrompt: z.string(),
  action: SmartActionSchema,
  summary: z.string(),
  mode: z.string(),
  model: z.string(),
  createdAt: z.number(),
});

export type SmartHistoryEntry = z.infer<typeof SmartHistoryEntrySchema>;

export const processAudioRpc = defineRpc({
  name: "smart_dictation.process_audio",
  input: z.object({
    audioBase64: z.string().min(1),
    sampleRate: z.number().int().min(8000).max(96000).default(16000),
    currentPrompt: z.string().default(""),
    agentId: z.string().nullable().optional(),
    workspaceId: z.string().nullable().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    rawText: z.string(),
    finalText: z.string(),
    action: SmartActionSchema,
    summary: z.string(),
    entryId: z.string().optional(),
    error: z.string().optional(),
  }),
});

export const improveTextRpc = defineRpc({
  name: "smart_dictation.improve_text",
  input: z.object({
    currentPrompt: z.string(),
    instruction: z.string().optional(),
    agentId: z.string().nullable().optional(),
    workspaceId: z.string().nullable().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    rawText: z.string(),
    finalText: z.string(),
    action: SmartActionSchema,
    summary: z.string(),
    entryId: z.string().optional(),
    error: z.string().optional(),
  }),
});

export const historyListRpc = defineRpc({
  name: "smart_dictation.history_list",
  input: z.object({
    limit: z.number().int().min(1).max(50).optional(),
  }),
  output: z.object({
    entries: z.array(SmartHistoryEntrySchema),
  }),
});

export const historyDeleteRpc = defineRpc({
  name: "smart_dictation.history_delete",
  input: z.object({
    id: z.string().min(1),
  }),
  output: z.object({
    ok: z.boolean(),
  }),
});

export const testPipelineRpc = defineRpc({
  name: "smart_dictation.test_pipeline",
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    sidecarOk: z.boolean(),
    litellmOk: z.boolean(),
    detail: z.string(),
  }),
});
