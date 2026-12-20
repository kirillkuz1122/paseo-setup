import type { PluginServerContext } from "@getpaseo/plugin/server";
import { realpath } from "node:fs/promises";
import { filesLinkRpc } from "./shared/rpc";
import { startFilesServer, type FilesServer } from "./server/web";

export default function contribute(server: PluginServerContext) {
  const started: Promise<FilesServer | null> = startFilesServer().catch((error: unknown) => {
    console.error("[paseo-files] could not start the web file manager:", error);
    return null;
  });

  server.handle(filesLinkRpc, async ({ workspaceId, path, mode }, { paseo }) => {
    const web = await started;
    if (!web) throw new Error("The file manager could not start (see the daemon log; the port may be busy).");
    // Roots are the directories of the workspaces Paseo knows, refreshed on every link request.
    const dirs: string[] = [];
    let current: string | undefined;
    const ids = new Map<string, string>();
    for (let page = 0; page < 50; page++) {
      const result = await paseo.workspaces.list({ page: { limit: 200, ...(current ? { cursor: current } : {}) } });
      for (const entry of result.entries) {
        const dir = entry.workspaceDirectory || entry.projectRootPath;
        if (!dir) continue;
        const real = await realpath(dir).catch(() => null);
        if (!real) continue;
        dirs.push(real);
        ids.set(entry.id, real);
      }
      const next = result.pageInfo?.nextCursor ?? undefined;
      if (!result.pageInfo?.hasMore || !next || next === current) break;
      current = next;
    }
    web.setRoots(dirs);
    const target = path ?? (workspaceId ? ids.get(workspaceId) : undefined);
    const query = new URLSearchParams({ k: web.token });
    if (target) { query.set("path", target); if (path && mode !== "browse") query.set("mode", mode); }
    return { url: `${web.config.publicUrl.replace(/\/$/, "")}/?${query}` };
  });

  return () => { void started.then((web) => web?.close()); };
}
