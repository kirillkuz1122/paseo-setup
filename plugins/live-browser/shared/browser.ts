import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const VIEWPORT_WIDTH = 1280;
export const VIEWPORT_HEIGHT = 800;
export const BrowserProfileSchema = z.enum(["Main", "Cloud"]);
export type BrowserProfile = z.infer<typeof BrowserProfileSchema>;

export const BrowserSettingsSchema = z.object({
  executablePath: z.string().default(""),
  profileDir: z.string().default(""),
  screencastQuality: z.number().int().min(30).max(95).default(72),
});

export const browserSettings = defineSettings({
  id: "live-browser-settings",
  scope: "host",
  version: 1,
  schema: BrowserSettingsSchema,
});

export const BrowserStateSchema = z.object({
  active: z.boolean(),
  profile: BrowserProfileSchema.default("Main"),
  sessionId: z.string().nullable(),
  agentId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  url: z.string(),
  title: z.string(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  loading: z.boolean(),
  viewportWidth: z.number().int().positive(),
  viewportHeight: z.number().int().positive(),
  takeover: z.boolean(),
  takeoverReason: z.string().nullable(),
  lastAction: z.string().nullable(),
  lastClick: z
    .object({
      x: z.number(),
      y: z.number(),
      by: z.enum(["agent", "user"]),
      at: z.number(),
    })
    .nullable(),
  updatedAt: z.number(),
});

export type BrowserState = z.infer<typeof BrowserStateSchema>;

export const BrowserFrameSchema = z.object({
  seq: z.number().int().nonnegative(),
  sessionId: z.string().optional(),
  dataUri: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  timestamp: z.number(),
});

export type BrowserFrame = z.infer<typeof BrowserFrameSchema>;

export const getBrowserStateRpc = defineRpc({
  name: "browser.state",
  input: z.object({}),
  output: BrowserStateSchema,
});

export const streamBrowserState = defineSubscription({
  name: "browser.state_stream",
  input: z.object({}),
  event: BrowserStateSchema,
});

export const streamBrowserFrames = defineSubscription({
  name: "browser.frame_stream",
  input: z.object({}),
  event: BrowserFrameSchema,
});

export const browserOpenRpc = defineRpc({
  name: "browser.open",
  input: z.object({
    url: z.string().optional(),
    agentId: z.string().nullable().optional(),
    workspaceId: z.string().nullable().optional(),
  }),
  output: BrowserStateSchema,
});

export const browserSwitchProfileRpc = defineRpc({
  name: "browser.switch_profile",
  input: z.object({
    profile: BrowserProfileSchema,
    agentId: z.string().nullable().optional(),
    workspaceId: z.string().nullable().optional(),
  }),
  output: BrowserStateSchema,
});

export const browserNavigateRpc = defineRpc({
  name: "browser.navigate",
  input: z.object({
    url: z.string().min(1),
  }),
  output: BrowserStateSchema,
});

export const browserHistoryRpc = defineRpc({
  name: "browser.history",
  input: z.object({
    action: z.enum(["back", "forward", "reload"]),
  }),
  output: BrowserStateSchema,
});

export const browserClickRpc = defineRpc({
  name: "browser.click",
  input: z.object({
    x: z.number(),
    y: z.number(),
    button: z.enum(["left", "right", "middle"]).optional(),
    clickCount: z.number().int().min(1).max(3).optional(),
  }),
  output: z.object({ ok: z.boolean() }),
});

export const browserTypeRpc = defineRpc({
  name: "browser.type",
  input: z.object({
    text: z.string(),
    submit: z.boolean().optional(),
  }),
  output: z.object({ ok: z.boolean() }),
});

export const browserKeyRpc = defineRpc({
  name: "browser.key",
  input: z.object({
    key: z.string().min(1),
  }),
  output: z.object({ ok: z.boolean() }),
});

export const browserScrollRpc = defineRpc({
  name: "browser.scroll",
  input: z.object({
    deltaX: z.number().default(0),
    deltaY: z.number(),
  }),
  output: z.object({ ok: z.boolean() }),
});

export const browserTakeoverRpc = defineRpc({
  name: "browser.takeover",
  input: z.object({
    takeover: z.boolean(),
    note: z.string().optional(),
  }),
  output: BrowserStateSchema,
});

export const browserCloseRpc = defineRpc({
  name: "browser.close",
  input: z.object({}),
  output: BrowserStateSchema,
});
