import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Returns a link to the web file manager. `path` (absolute) opens that file's folder; omitted opens the workspace.
export const filesLinkRpc = defineRpc({
  name: "files.link",
  input: z.object({ workspaceId: z.string().optional(), path: z.string().optional(), mode: z.enum(["browse", "download", "edit"]).default("browse") }),
  output: z.object({ url: z.string() }),
});
