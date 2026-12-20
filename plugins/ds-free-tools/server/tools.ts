import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { defineAgentTool, type AgentToolDefinition, type AgentToolResult } from "@getpaseo/plugin/server";
import { z } from "zod";

const execFileAsync = promisify(execFile);
const DEFAULT_DS_CONTEXT_CLI = path.join(os.homedir(), "plugins", "ds-free-context", "bin", "ds-context-cli");

const DEFAULT_DS_FREE_DIR = path.join(os.homedir(), "services", "ds-free");
const DEFAULT_BASE_URL = "http://127.0.0.1:4000";
const DEFAULT_SIDECAR_URL = "http://127.0.0.1:4011";

function dsFreeDir(): string {
  return process.env.DS_FREE_DIR?.trim() || DEFAULT_DS_FREE_DIR;
}

function baseUrl(): string {
  return (process.env.DS_FREE_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

function sidecarUrl(): string {
  return (process.env.DS_FREE_SIDECAR_URL?.trim() || DEFAULT_SIDECAR_URL).replace(/\/+$/, "");
}

async function readSecret(filename: string): Promise<string> {
  const full = path.join(dsFreeDir(), filename);
  const raw = await readFile(full, "utf8");
  const value = raw.trim();
  if (!value) {
    throw new Error(`Empty secret file: ${full}`);
  }
  return value;
}

function resolveAgentPath(cwd: string | undefined, target: string): string {
  if (path.isAbsolute(target)) {
    return target;
  }
  return path.resolve(cwd || "/tmp", target);
}

function slugify(text: string): string {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  return cleaned || "image";
}

function combineSignals(parent: AbortSignal, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return typeof AbortSignal.any === "function" ? AbortSignal.any([parent, timeout]) : timeout;
}

async function errorText(res: Response): Promise<string> {
  const body = await res.text().catch(() => "");
  return `HTTP ${res.status} ${res.statusText}${body ? `: ${body.slice(0, 500)}` : ""}`;
}

function dsContextCliPath(): string {
  return process.env.DS_CONTEXT_CLI?.trim() || DEFAULT_DS_CONTEXT_CLI;
}

async function runDsContextCli(
  args: string[],
  signal: AbortSignal,
  timeoutMs = 180_000,
): Promise<AgentToolResult> {
  try {
    const { stdout } = await execFileAsync(dsContextCliPath(), ["--json", ...args], {
      signal: combineSignals(signal, timeoutMs),
      maxBuffer: 10 * 1024 * 1024,
    });
    const parsed = JSON.parse(stdout) as { ok?: boolean; text?: string; error?: string };
    if (!parsed.ok) {
      return { isError: true, text: parsed.error || "ds-context-cli returned error" };
    }
    return { text: parsed.text || "" };
  } catch (err) {
    if (err && typeof err === "object" && "stdout" in err && typeof err.stdout === "string") {
      try {
        const parsed = JSON.parse(err.stdout) as { error?: string };
        if (parsed.error) {
          return { isError: true, text: parsed.error };
        }
      } catch {
        // fall through to generic error formatting
      }
    }
    return { isError: true, text: err instanceof Error ? err.message : String(err) };
  }
}

export function createDsFreeTools(): AgentToolDefinition[] {
  return [
    defineAgentTool({
      name: "ds_free_web_search",
      title: "Exa Web Search (ds-free)",
      description:
        "Searches the web via local ds-free Exa MCP gateway (/search -> web_search_exa). Returns up to 10 results with title, URL, date, and text highlights.",
      input: z.object({
        query: z.string().min(1).describe("Search query"),
        max_results: z.number().int().min(1).max(10).default(5).describe("Maximum number of results (1-10)"),
      }),
      execute: async (input, ctx): Promise<AgentToolResult> => {
        try {
          const key = await readSecret("sidecar.key");
          const res = await fetch(`${sidecarUrl()}/search`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${key}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ query: input.query, numResults: input.max_results }),
            signal: combineSignals(ctx.signal, 30_000),
          });
          if (!res.ok) {
            return { isError: true, text: `ds_free_web_search failed: ${await errorText(res)}` };
          }
          const data = (await res.json()) as {
            results?: Array<{ url?: string; title?: string; text?: string; publishedDate?: string | null }>;
          };
          const results = data.results ?? [];
          if (results.length === 0) {
            return { text: `No results found for: ${input.query}`, structuredContent: data };
          }
          const formatted = results
            .map((r, i) => {
              const parts = [`${i + 1}. ${r.title || "(no title)"}`, `   URL: ${r.url || ""}`];
              if (r.publishedDate) parts.push(`   Date: ${r.publishedDate}`);
              if (r.text) parts.push(`   ${r.text.trim()}`);
              return parts.join("\n");
            })
            .join("\n\n");
          return { text: formatted, structuredContent: data };
        } catch (err) {
          return { isError: true, text: err instanceof Error ? err.message : String(err) };
        }
      },
    }),

    defineAgentTool({
      name: "ds_free_generate_image",
      title: "Generate Image (GigaChat)",
      description:
        "Generates an image with local ds-free (gigachat-image / GigaChat-2-Max) and saves the JPEG file to disk. Takes ~50-75 seconds. Returns the saved file path and revised_prompt.",
      input: z.object({
        prompt: z.string().min(1).describe("Image prompt in Russian or English"),
        size: z
          .enum(["1792x1024", "1024x1792", "1024x1024"])
          .optional()
          .describe("Aspect ratio hint: 1792x1024 (landscape), 1024x1792 (portrait), 1024x1024 (square); omit for default 3:2"),
        output_path: z
          .string()
          .optional()
          .describe("Optional target .jpg path (relative to cwd or absolute). Defaults to <cwd>/ds-free-images/<timestamp>-<slug>.jpg"),
      }),
      execute: async (input, ctx): Promise<AgentToolResult> => {
        try {
          const key = await readSecret("master.key");
          const payload: Record<string, unknown> = {
            model: "gigachat-image",
            prompt: input.prompt,
          };
          if (input.size) {
            payload.size = input.size;
          }
          const res = await fetch(`${baseUrl()}/v1/images/generations`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${key}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(payload),
            signal: combineSignals(ctx.signal, 180_000),
          });
          if (!res.ok) {
            return { isError: true, text: `ds_free_generate_image failed: ${await errorText(res)}` };
          }
          const data = (await res.json()) as {
            data?: Array<{ b64_json?: string; revised_prompt?: string | null }>;
          };
          const item = data.data?.[0];
          if (!item?.b64_json) {
            return { isError: true, text: "ds_free_generate_image returned no image data" };
          }
          const defaultRel = path.join(
            "ds-free-images",
            `${Date.now()}-${slugify(input.prompt)}.jpg`,
          );
          const outPath = resolveAgentPath(ctx.agent.cwd, input.output_path || defaultRel);
          await mkdir(path.dirname(outPath), { recursive: true });
          const bytes = Buffer.from(item.b64_json, "base64");
          await writeFile(outPath, bytes);
          const lines = [`Saved generated image to: ${outPath} (${bytes.length} bytes)`];
          if (item.revised_prompt) {
            lines.push(`Model note: ${item.revised_prompt}`);
          }
          return {
            text: lines.join("\n"),
            structuredContent: {
              path: outPath,
              bytes: bytes.length,
              revised_prompt: item.revised_prompt ?? null,
            },
          };
        } catch (err) {
          return { isError: true, text: err instanceof Error ? err.message : String(err) };
        }
      },
    }),

    defineAgentTool({
      name: "ds_free_transcribe_audio",
      title: "Transcribe Audio (GigaChat ASR)",
      description:
        "Transcribes an audio file (mp3, wav, ogg, webm, m4a, flac) via local ds-free GigaChat ASR.",
      input: z.object({
        file_path: z.string().min(1).describe("Path to the audio file (relative to cwd or absolute)"),
        response_format: z
          .enum(["json", "text", "verbose_json", "srt", "vtt"])
          .default("text")
          .describe("Output format"),
      }),
      execute: async (input, ctx): Promise<AgentToolResult> => {
        try {
          const key = await readSecret("sidecar.key");
          const fullPath = resolveAgentPath(ctx.agent.cwd, input.file_path);
          const audioBytes = await readFile(fullPath);
          const form = new FormData();
          form.append("model", "whisper-1");
          form.append("response_format", input.response_format);
          form.append("file", new Blob([audioBytes]), path.basename(fullPath));
          const res = await fetch(`${sidecarUrl()}/v1/audio/transcriptions`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${key}`,
            },
            body: form,
            signal: combineSignals(ctx.signal, 180_000),
          });
          if (!res.ok) {
            return { isError: true, text: `ds_free_transcribe_audio failed: ${await errorText(res)}` };
          }
          const ct = res.headers.get("content-type") || "";
          if (ct.includes("application/json")) {
            const data = (await res.json()) as { text?: string };
            return { text: data.text ?? JSON.stringify(data), structuredContent: data };
          }
          return { text: await res.text() };
        } catch (err) {
          return { isError: true, text: err instanceof Error ? err.message : String(err) };
        }
      },
    }),

    defineAgentTool({
      name: "ds_free_read_file",
      title: "Read File Context (DeepSeek)",
      description:
        "Reads a file via local unlimited DeepSeek and extracts only relevant context, exact L<start>-L<end> ranges, or a summary. Best for large files (>400 lines), logs, configs, or specs. Always read cited lines directly before editing.",
      input: z.object({
        file_path: z.string().min(1).describe("Path to the file (relative to cwd or absolute)"),
        query: z.string().min(1).describe("What to extract, locate, or understand from the file"),
        mode: z
          .enum(["extract", "locate", "summary"])
          .default("extract")
          .describe("extract: snippets + explanation; locate: compact line ranges; summary: overview"),
        start_line: z.number().int().min(1).optional().describe("Optional 1-based start line"),
        end_line: z.number().int().min(1).optional().describe("Optional 1-based end line"),
        model: z
          .string()
          .default("deepseek-v4.1-flash")
          .describe("Local ds-free DeepSeek model (e.g. deepseek-v4.1-flash, deepseek-v4-pro)"),
      }),
      execute: async (input, ctx): Promise<AgentToolResult> => {
        const args = ["read", "--file-path", input.file_path, "--query", input.query, "--mode", input.mode, "--model", input.model];
        if (input.start_line !== undefined) args.push("--start-line", String(input.start_line));
        if (input.end_line !== undefined) args.push("--end-line", String(input.end_line));
        if (ctx.agent.cwd) args.push("--cwd", ctx.agent.cwd);
        return runDsContextCli(args, ctx.signal);
      },
    }),

    defineAgentTool({
      name: "ds_free_scan_files",
      title: "Scan Files (DeepSeek Map-Reduce)",
      description:
        "Scans multiple candidate files in parallel via DeepSeek Map-Reduce. Supports explicit paths, glob, and regex grep pre-filtering. Returns findings grouped by path:Lstart-Lend.",
      input: z.object({
        query: z.string().min(1).describe("Question to answer across candidate files"),
        root_dir: z.string().optional().describe("Project root directory (defaults to cwd / git root)"),
        paths: z.array(z.string()).optional().describe("Explicit file or directory paths to scan"),
        glob_pattern: z.string().optional().describe("Optional fnmatch/glob filter (e.g. *.ts or src/**)"),
        grep_pattern: z.string().optional().describe("Optional regex pre-filter to prioritize matching files"),
        max_files: z.number().int().min(1).max(60).default(25).describe("Maximum files to scan (1-60)"),
        model: z.string().default("deepseek-v4.1-flash").describe("DeepSeek model"),
      }),
      execute: async (input, ctx): Promise<AgentToolResult> => {
        const args = ["scan", "--query", input.query, "--max-files", String(input.max_files), "--model", input.model];
        if (input.root_dir) args.push("--root-dir", input.root_dir);
        if (input.paths && input.paths.length > 0) args.push("--paths", ...input.paths);
        if (input.glob_pattern) args.push("--glob", input.glob_pattern);
        if (input.grep_pattern) args.push("--grep", input.grep_pattern);
        if (ctx.agent.cwd) args.push("--cwd", ctx.agent.cwd);
        return runDsContextCli(args, ctx.signal, 240_000);
      },
    }),

    defineAgentTool({
      name: "ds_free_index_project",
      title: "Index Project (DeepSeek File Cards)",
      description:
        "Builds or incrementally refreshes a cached File Cards index + repo_map.md in ~/.cache/ds-free-context/ using DeepSeek (only changed files by SHA-256 are re-indexed).",
      input: z.object({
        root_dir: z.string().optional().describe("Project root (defaults to cwd / git root)"),
        force: z.boolean().default(false).describe("Force full re-index"),
        max_files: z.number().int().min(1).max(500).default(250).describe("Maximum files to index"),
        model: z.string().default("deepseek-v4.1-flash").describe("DeepSeek model"),
      }),
      execute: async (input, ctx): Promise<AgentToolResult> => {
        const args = ["index", "--max-files", String(input.max_files), "--model", input.model];
        if (input.root_dir) args.push("--root-dir", input.root_dir);
        if (input.force) args.push("--force");
        if (ctx.agent.cwd) args.push("--cwd", ctx.agent.cwd);
        return runDsContextCli(args, ctx.signal, 300_000);
      },
    }),

    defineAgentTool({
      name: "ds_free_ask_project",
      title: "Ask Project (DeepSeek Index + Live Verify)",
      description:
        "Answers cross-file architectural questions about a project: auto-refreshes changed files in the cached index, picks relevant files from File Cards, and verifies against live disk files with exact path:Lstart-Lend citations.",
      input: z.object({
        query: z.string().min(1).describe("Architectural or cross-file question"),
        root_dir: z.string().optional().describe("Project root (defaults to cwd / git root)"),
        auto_refresh: z.boolean().default(true).describe("Incrementally refresh modified files before querying"),
        deep_verify: z.boolean().default(true).describe("Verify candidate files directly from live disk files"),
        max_verify_files: z.number().int().min(1).max(20).default(10).describe("Max candidate files to inspect live"),
        model: z.string().default("deepseek-v4.1-flash").describe("DeepSeek model"),
      }),
      execute: async (input, ctx): Promise<AgentToolResult> => {
        const args = [
          "ask",
          "--query",
          input.query,
          "--max-verify-files",
          String(input.max_verify_files),
          "--model",
          input.model,
        ];
        if (input.root_dir) args.push("--root-dir", input.root_dir);
        if (!input.auto_refresh) args.push("--no-refresh");
        if (!input.deep_verify) args.push("--no-verify");
        if (ctx.agent.cwd) args.push("--cwd", ctx.agent.cwd);
        return runDsContextCli(args, ctx.signal, 300_000);
      },
    }),

    defineAgentTool({
      name: "ds_free_summarize_log",
      title: "Summarize Log (DeepSeek)",
      description:
        "Compresses a large build/test/daemon log into a concise <20-line root-cause summary with file:line citations via unlimited DeepSeek.",
      input: z.object({
        log_path: z.string().optional().describe("Path to log file"),
        log_text: z.string().optional().describe("Or raw log text"),
        focus: z.string().default("Find root cause, failing tests/commands, and exact file:line references."),
        tail_lines: z.number().int().min(50).max(4000).default(800),
        model: z.string().default("deepseek-v4.1-flash"),
      }),
      execute: async (input, ctx): Promise<AgentToolResult> => {
        const args = ["log", "--focus", input.focus, "--tail-lines", String(input.tail_lines), "--model", input.model];
        if (input.log_path) args.push("--log-path", input.log_path);
        if (input.log_text) args.push("--log-text", input.log_text);
        if (ctx.agent.cwd) args.push("--cwd", ctx.agent.cwd);
        return runDsContextCli(args, ctx.signal, 180_000);
      },
    }),

    defineAgentTool({
      name: "ds_free_review_diff",
      title: "Pre-Commit Diff Review (DeepSeek V4.1 Flash)",
      description:
        "Optional fast pre-commit git diff review via unlimited DeepSeek V4.1 Flash (bugs, secrets, edge cases).",
      input: z.object({
        repo_dir: z.string().optional().describe("Git repository path (defaults to cwd)"),
        staged_only: z.boolean().default(false),
        model: z.string().default("deepseek-v4.1-flash"),
      }),
      execute: async (input, ctx): Promise<AgentToolResult> => {
        const args = ["diff", "--model", input.model];
        if (input.repo_dir) args.push("--repo-dir", input.repo_dir);
        if (input.staged_only) args.push("--staged");
        if (ctx.agent.cwd) args.push("--cwd", ctx.agent.cwd);
        return runDsContextCli(args, ctx.signal, 180_000);
      },
    }),
  ];
}
