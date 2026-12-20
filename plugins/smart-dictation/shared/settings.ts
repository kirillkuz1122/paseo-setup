import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const SmartDictationModeSchema = z.enum([
  "smart",
  "clean",
  "structured",
]);

export type SmartDictationMode = z.infer<typeof SmartDictationModeSchema>;

export const SmartDictationModelSchema = z.enum([
  "deepseek-v4.1-flash",
  "deepseek-v4-flash",
  "deepseek-v4-pro",
  "GigaChat-4-708B-A41B",
]);

export type SmartDictationModel = z.infer<typeof SmartDictationModelSchema>;

export const SmartDictationSettingsSchema = z.object({
  mode: SmartDictationModeSchema.default("smart"),
  model: SmartDictationModelSchema.default("deepseek-v4.1-flash"),
  customGlossary: z.string().default(""),
  customInstructions: z.string().default(""),
});

export type SmartDictationSettings = z.infer<typeof SmartDictationSettingsSchema>;

export const DEFAULT_SETTINGS: SmartDictationSettings = {
  mode: "smart",
  model: "deepseek-v4.1-flash",
  customGlossary: "",
  customInstructions: "",
};

export const smartDictationSettings = defineSettings({
  id: "settings",
  scope: "host",
  version: 1,
  schema: SmartDictationSettingsSchema,
});

export const smartDictationSettingsRpc = settingsRpc(smartDictationSettings.id);
