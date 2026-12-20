import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_CONTINUE_PROMPT =
  "Continue from where you left off and finish the remaining task. Do not repeat already completed steps.";

export const AutoContinueSettingsSchema = z.object({
  continuePrompt: z.string().min(1).default(DEFAULT_CONTINUE_PROMPT),
  bufferSeconds: z.number().int().min(0).max(3600).default(15),
  maxAttempts: z.number().int().min(1).max(100).default(20),
  fallbackRetryMinutes: z.number().int().min(1).max(120).default(5),
});

export type AutoContinueSettings = z.infer<typeof AutoContinueSettingsSchema>;

export const DEFAULT_SETTINGS: AutoContinueSettings = {
  continuePrompt: DEFAULT_CONTINUE_PROMPT,
  bufferSeconds: 15,
  maxAttempts: 20,
  fallbackRetryMinutes: 5,
};

export const autoContinueSettings = defineSettings({
  id: "settings",
  scope: "host",
  version: 1,
  schema: AutoContinueSettingsSchema,
});

export const autoContinueSettingsRpc = settingsRpc(autoContinueSettings.id);
