import { defineAgentTool, type AgentToolDefinition, type AgentToolResult } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { LiveBrowserManager, PageSnapshot } from "./browser-manager";

export interface BrowserActionOwner {
  agentId?: string | null;
  workspaceId?: string | null;
}

function formatSnapshotText(snap: PageSnapshot): string {
  const lines: string[] = [
    `URL: ${snap.url}`,
    `Title: ${snap.title || "(no title)"}`,
    "",
    "Interactive elements (visible in viewport):",
  ];

  if (snap.elements.length === 0) {
    lines.push("  (none detected)");
  } else {
    for (const el of snap.elements) {
      const desc = [
        el.tag,
        el.type ? `type=${el.type}` : "",
        el.role ? `role=${el.role}` : "",
        el.text ? `"${el.text}"` : "",
        el.placeholder ? `placeholder="${el.placeholder}"` : "",
        el.ariaLabel ? `aria="${el.ariaLabel}"` : "",
        el.href ? `-> ${el.href}` : "",
      ]
        .filter(Boolean)
        .join(" ");
      lines.push(`  [${el.ref}] (${el.x},${el.y}) ${desc}`);
    }
  }

  if (snap.textExcerpt) {
    lines.push("", "Page text excerpt:", snap.textExcerpt);
  }
  return lines.join("\n");
}

export async function runBrowserAction(
  manager: LiveBrowserManager,
  action: string,
  input: Record<string, unknown>,
  owner: BrowserActionOwner,
  signal?: AbortSignal,
): Promise<AgentToolResult> {
  try {
    switch (action) {
      case "open": {
        const url = typeof input.url === "string" ? input.url : "about:blank";
        await manager.openUrl(url, "agent", owner, signal);
        const snap = await manager.getSnapshot();
        return { text: formatSnapshotText(snap), structuredContent: snap };
      }
      case "snapshot": {
        await manager.waitIfTakeoverActive(signal);
        await manager.ensureSession(owner);
        const snap = await manager.getSnapshot();
        return { text: formatSnapshotText(snap), structuredContent: snap };
      }
      case "click": {
        const msg = await manager.clickByRefOrSelector(
          {
            ref: typeof input.ref === "number" ? input.ref : undefined,
            selector: typeof input.selector === "string" ? input.selector : undefined,
            x: typeof input.x === "number" ? input.x : undefined,
            y: typeof input.y === "number" ? input.y : undefined,
          },
          "agent",
          signal,
        );
        const snap = await manager.getSnapshot();
        return { text: `${msg}\n\n${formatSnapshotText(snap)}`, structuredContent: snap };
      }
      case "type": {
        const text = typeof input.text === "string" ? input.text : "";
        await manager.typeText(text, "agent", {
          ref: typeof input.ref === "number" ? input.ref : undefined,
          selector: typeof input.selector === "string" ? input.selector : undefined,
          clear: input.clear === true,
          submit: input.submit === true,
          signal,
        });
        const snap = await manager.getSnapshot();
        return { text: `Typed text.\n\n${formatSnapshotText(snap)}`, structuredContent: snap };
      }
      case "press": {
        const key = typeof input.key === "string" ? input.key : "Enter";
        await manager.pressKey(key, "agent", signal);
        const snap = await manager.getSnapshot();
        return { text: `Pressed ${key}.\n\n${formatSnapshotText(snap)}`, structuredContent: snap };
      }
      case "scroll": {
        const deltaY = typeof input.deltaY === "number" ? input.deltaY : 500;
        const deltaX = typeof input.deltaX === "number" ? input.deltaX : 0;
        await manager.scroll(deltaX, deltaY, "agent", signal);
        const snap = await manager.getSnapshot();
        return { text: formatSnapshotText(snap), structuredContent: snap };
      }
      case "takeover": {
        const reason =
          typeof input.reason === "string" && input.reason.trim()
            ? input.reason.trim()
            : "Войдите в аккаунт или подтвердите действие в окне Live Browser, затем нажмите «Вернуть агенту».";
        const result = await manager.requestHumanTakeover(reason, owner, signal);
        return {
          text: `Human completed takeover.${result.note ? ` Note: ${result.note}` : ""}\n\n${formatSnapshotText(result.snapshot)}`,
          structuredContent: result,
        };
      }
      case "close": {
        await manager.close();
        return { text: "Live Browser closed." };
      }
      default:
        return { isError: true, text: `Unknown browser action: ${action}` };
    }
  } catch (err) {
    return {
      isError: true,
      text: err instanceof Error ? err.message : String(err),
    };
  }
}

export function createLiveBrowserTools(manager: LiveBrowserManager): AgentToolDefinition[] {
  return [
    defineAgentTool({
      name: "live_browser_open",
      title: "Open URL in Live Browser",
      description:
        "Opens a URL in the visible Live Browser panel inside Paseo so the user can watch and take over anytime.",
      input: z.object({ url: z.string() }),
      execute: (input, ctx) =>
        runBrowserAction(
          manager,
          "open",
          input,
          { agentId: ctx.agent.id, workspaceId: ctx.agent.workspaceId },
          ctx.signal,
        ),
    }),
    defineAgentTool({
      name: "live_browser_snapshot",
      title: "Inspect Live Browser page",
      description: "Returns the current URL, title, visible interactive element refs, and page text.",
      input: z.object({}),
      execute: (_input, ctx) =>
        runBrowserAction(
          manager,
          "snapshot",
          {},
          { agentId: ctx.agent.id, workspaceId: ctx.agent.workspaceId },
          ctx.signal,
        ),
    }),
    defineAgentTool({
      name: "live_browser_click",
      title: "Click in Live Browser",
      description: "Clicks an element by ref number from snapshot, CSS selector, or x/y coordinates.",
      input: z.object({
        ref: z.number().int().optional(),
        selector: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
      }),
      execute: (input, ctx) =>
        runBrowserAction(
          manager,
          "click",
          input,
          { agentId: ctx.agent.id, workspaceId: ctx.agent.workspaceId },
          ctx.signal,
        ),
    }),
    defineAgentTool({
      name: "live_browser_type",
      title: "Type into Live Browser",
      description: "Types text into a field (optional ref or selector) and optionally submits with Enter.",
      input: z.object({
        text: z.string(),
        ref: z.number().int().optional(),
        selector: z.string().optional(),
        clear: z.boolean().optional(),
        submit: z.boolean().optional(),
      }),
      execute: (input, ctx) =>
        runBrowserAction(
          manager,
          "type",
          input,
          { agentId: ctx.agent.id, workspaceId: ctx.agent.workspaceId },
          ctx.signal,
        ),
    }),
    defineAgentTool({
      name: "live_browser_press",
      title: "Press key in Live Browser",
      description: "Presses a keyboard key (e.g. Enter, Tab, Escape, Backspace).",
      input: z.object({ key: z.string() }),
      execute: (input, ctx) =>
        runBrowserAction(
          manager,
          "press",
          input,
          { agentId: ctx.agent.id, workspaceId: ctx.agent.workspaceId },
          ctx.signal,
        ),
    }),
    defineAgentTool({
      name: "live_browser_scroll",
      title: "Scroll Live Browser",
      description: "Scrolls the page vertically/horizontally (positive deltaY scrolls down).",
      input: z.object({
        deltaY: z.number().default(500),
        deltaX: z.number().default(0),
      }),
      execute: (input, ctx) =>
        runBrowserAction(
          manager,
          "scroll",
          input,
          { agentId: ctx.agent.id, workspaceId: ctx.agent.workspaceId },
          ctx.signal,
        ),
    }),
    defineAgentTool({
      name: "live_browser_takeover",
      title: "Hand control to user for login",
      description:
        "Pauses browser automation and prompts the user in Paseo UI to take over (e.g. enter login, password, 2FA, or pass a human check), resuming when the user clicks Return Control.",
      input: z.object({ reason: z.string() }),
      execute: (input, ctx) =>
        runBrowserAction(
          manager,
          "takeover",
          input,
          { agentId: ctx.agent.id, workspaceId: ctx.agent.workspaceId },
          ctx.signal,
        ),
    }),
    defineAgentTool({
      name: "live_browser_close",
      title: "Close Live Browser",
      description: "Closes the Live Browser session and hides the browser panel indicator.",
      input: z.object({}),
      execute: (_input, ctx) =>
        runBrowserAction(
          manager,
          "close",
          {},
          { agentId: ctx.agent.id, workspaceId: ctx.agent.workspaceId },
          ctx.signal,
        ),
    }),
  ];
}
