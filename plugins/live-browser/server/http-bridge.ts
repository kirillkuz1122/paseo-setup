import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { LiveBrowserManager } from "./browser-manager";
import { runBrowserAction } from "./tools";

export interface HttpBridgeHandle {
  url: string;
  token: string;
  close(): Promise<void>;
}

function runtimeFilePath(): string {
  return path.join(os.homedir(), ".paseo", "live-browser-runtime.json");
}

function constantTimeTokenMatch(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function startHttpBridge(manager: LiveBrowserManager): Promise<HttpBridgeHandle> {
  const token = randomBytes(24).toString("hex");

  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/action") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    const authHeader = req.headers.authorization ?? "";
    const provided = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!provided || !constantTimeTokenMatch(provided, token)) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
      return;
    }

    const action = typeof payload.action === "string" ? payload.action : "";
    const input =
      payload.input && typeof payload.input === "object"
        ? (payload.input as Record<string, unknown>)
        : {};
    const agentId = typeof payload.agentId === "string" ? payload.agentId : null;
    const workspaceId = typeof payload.workspaceId === "string" ? payload.workspaceId : null;

    const ac = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) ac.abort();
    });

    const result = await runBrowserAction(manager, action, input, { agentId, workspaceId }, ac.signal);
    res.writeHead(result.isError ? 400 : 200, { "content-type": "application/json" });
    res.end(JSON.stringify(result));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind Live Browser HTTP bridge");
  }

  const url = `http://127.0.0.1:${addr.port}`;
  const filePath = runtimeFilePath();
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify({ url, token, pid: process.pid }), { mode: 0o600 });

  return {
    url,
    token,
    async close() {
      rmSync(filePath, { force: true });
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
