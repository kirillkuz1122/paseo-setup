import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, realpath, rename, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { PAGE } from "./page";

const MAX_TEXT_BYTES = 5 * 1024 * 1024;
const dir = path.join(os.homedir(), ".paseo");
const tokenFile = path.join(dir, "files-token");
const configFile = path.join(dir, "files-config.json");
const trashDir = path.join(dir, "files-trash");

export interface FilesConfig { port: number; bind: string; publicUrl: string }
export interface FilesServer { token: string; config: FilesConfig; setRoots(roots: string[]): void; close(): Promise<void> }

async function loadToken(): Promise<string> {
  try {
    const existing = (await readFile(tokenFile, "utf8")).trim();
    if (existing.length >= 32) return existing;
  } catch {}
  const token = randomBytes(24).toString("hex");
  await mkdir(dir, { recursive: true });
  await writeFile(tokenFile, token + "\n", { mode: 0o600 });
  return token;
}

async function loadConfig(): Promise<FilesConfig> {
  const defaults: FilesConfig = { port: 9420, bind: "127.0.0.1", publicUrl: process.env.PASEO_FILES_PUBLIC_URL || "http://127.0.0.1:9420" };
  try {
    return { ...defaults, ...JSON.parse(await readFile(configFile, "utf8")) };
  } catch {
    await mkdir(dir, { recursive: true });
    await writeFile(configFile, JSON.stringify(defaults, null, 2) + "\n");
    return defaults;
  }
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const within = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
};

export async function startFilesServer(): Promise<FilesServer> {
  const token = await loadToken();
  const config = await loadConfig();
  let roots: string[] = [];

  const allowedRoots = () => (roots.length ? roots : [os.homedir()]);

  // Resolves symlinks (also for a path that does not exist yet) and keeps the result inside a root.
  async function safe(input: string | null): Promise<string> {
    if (!input || !path.isAbsolute(input)) throw new HttpError(400, "Absolute path required");
    const full = path.resolve(input);
    let real: string;
    try { real = await realpath(full); }
    catch { real = path.join(await realpath(path.dirname(full)).catch(() => { throw new HttpError(404, "Not found"); }), path.basename(full)); }
    if (!allowedRoots().some((root) => within(root, real))) throw new HttpError(403, "Outside the workspaces");
    return real;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const cookie = /(?:^|;\s*)pf=([0-9a-f]+)/.exec(req.headers.cookie ?? "")?.[1] ?? "";
    const key = url.searchParams.get("k") ?? "";
    try {
      if (key) {
        if (!same(key, token)) throw new HttpError(401, "Invalid link");
        url.searchParams.delete("k");
        res.writeHead(302, {
          "set-cookie": `pf=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000${req.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""}`,
          // Relative, so it works behind a path prefix such as /f/ that the proxy strips.
          location: "./" + (url.search || ""),
        });
        return void res.end();
      }
      if (!same(cookie, token)) throw new HttpError(401, "Open the file manager from Paseo (Files button). The link has expired or is missing.");
      if (req.method !== "GET" && req.headers["x-pf"] !== "1") throw new HttpError(403, "Bad request");
      await route(req, res, url);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : (error as NodeJS.ErrnoException).code === "ENOENT" ? 404 : 500;
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: message }));
    }
  });

  async function route(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    const p = url.pathname;
    const json = (value: unknown) => {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(value));
    };
    if (p === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return void res.end(PAGE);
    }
    if (p === "/api/roots") return json({ roots: allowedRoots() });
    if (p === "/api/ls") {
      const target = await safe(url.searchParams.get("path"));
      const names = await readdir(target, { withFileTypes: true });
      const entries = (await Promise.all(names.map(async (entry) => {
        const info = await stat(path.join(target, entry.name)).catch(() => null);
        return info ? { name: entry.name, dir: info.isDirectory(), size: info.size, mtime: info.mtimeMs } : null;
      }))).filter((entry) => entry !== null);
      return json({ path: target, entries });
    }
    if (p === "/api/dl") {
      const target = await safe(url.searchParams.get("path"));
      const info = await stat(target);
      if (!info.isFile()) throw new HttpError(400, "Not a file");
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": info.size,
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(target))}`,
        "x-content-type-options": "nosniff",
      });
      return void (await pipeline(createReadStream(target), res));
    }
    if (p === "/api/read") {
      const target = await safe(url.searchParams.get("path"));
      const info = await stat(target);
      if (!info.isFile()) throw new HttpError(400, "Not a file");
      if (info.size > MAX_TEXT_BYTES) throw new HttpError(413, "File is too large to edit here (limit 5 MB). Download it instead.");
      const bytes = await readFile(target);
      if (bytes.includes(0)) throw new HttpError(415, "This is not a text file. Download it instead.");
      return json({ text: bytes.toString("utf8"), mtime: info.mtimeMs });
    }
    if (p === "/api/save" && req.method === "PUT") {
      const target = await safe(url.searchParams.get("path"));
      const expected = Number(url.searchParams.get("mtime"));
      const existing = await stat(target).catch(() => null);
      if (existing && expected && Math.abs(existing.mtimeMs - expected) > 1 && url.searchParams.get("force") !== "1") {
        throw new HttpError(409, "The file changed on the server since you opened it.");
      }
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > MAX_TEXT_BYTES) throw new HttpError(413, "Too large"); chunks.push(chunk as Buffer); }
      await writeFile(target, Buffer.concat(chunks));
      return json({ mtime: (await stat(target)).mtimeMs });
    }
    if (p === "/api/upload" && req.method === "POST") {
      const folder = await safe(url.searchParams.get("dir"));
      const name = path.basename(url.searchParams.get("name") ?? "");
      if (!name || name === "." || name === "..") throw new HttpError(400, "Bad file name");
      const target = await safe(path.join(folder, name));
      if (url.searchParams.get("overwrite") !== "1" && await stat(target).then(() => true, () => false)) throw new HttpError(409, `${name} already exists`);
      const part = `${target}.part-${randomBytes(4).toString("hex")}`;
      try { await pipeline(req, createWriteStream(part, { flags: "wx" })); await rename(part, target); }
      catch (error) { await rename(part, `${part}.failed`).catch(() => {}); throw error; }
      return json({ ok: true });
    }
    if (p === "/api/mkdir" && req.method === "POST") {
      await mkdir(await safe(url.searchParams.get("path")));
      return json({ ok: true });
    }
    if (p === "/api/newfile" && req.method === "POST") {
      const target = await safe(url.searchParams.get("path"));
      await writeFile(target, "", { flag: "wx" });
      return json({ ok: true });
    }
    if (p === "/api/rename" && req.method === "POST") {
      const from = await safe(url.searchParams.get("from"));
      const to = await safe(url.searchParams.get("to"));
      if (await stat(to).then(() => true, () => false)) throw new HttpError(409, "Target already exists");
      await rename(from, to);
      return json({ ok: true });
    }
    // Delete moves to a trash folder, so a mis-tap on a phone is recoverable.
    if (p === "/api/delete" && req.method === "POST") {
      const target = await safe(url.searchParams.get("path"));
      if (allowedRoots().includes(target)) throw new HttpError(400, "Cannot delete a workspace root");
      await mkdir(trashDir, { recursive: true });
      await rename(target, path.join(trashDir, `${Date.now()}-${path.basename(target)}`)).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== "EXDEV") throw error;
        throw new HttpError(500, "Trash is on another disk; delete in a terminal");
      });
      return json({ ok: true });
    }
    throw new HttpError(404, "Not found");
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.bind, () => resolve());
  });
  return {
    token, config,
    setRoots(next) { roots = [...new Set(next)]; },
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); }),
  };
}

class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
