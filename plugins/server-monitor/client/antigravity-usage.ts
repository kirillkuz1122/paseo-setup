import type { PluginPaseoApi, TerminalRef, WorkspaceRef } from "@getpaseo/plugin/client";
import type { ToastApi } from "@getpaseo/plugin/client/ui";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForTerminalRef(
  getTerminals: (() => readonly TerminalRef[]) | undefined,
  terminalId: string,
  timeoutMs = 4000,
): Promise<TerminalRef | null> {
  if (!getTerminals) return null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = getTerminals().find((item) => item.id === terminalId);
    if (match) return match;
    await delay(150);
  }
  return null;
}

function isAgyPromptReady(captured: string): boolean {
  return (
    captured.includes("for shortcuts") ||
    captured.includes("Auto mode") ||
    /(?:^|\n)\s*>\s*/.test(captured)
  );
}

export async function openAntigravityUsage(options: {
  paseo: PluginPaseoApi;
  workspaceId?: string;
  hostId?: string;
  getWorkspaces?: () => readonly WorkspaceRef[];
  getTerminals?: () => readonly TerminalRef[];
  toast?: ToastApi | null;
}): Promise<void> {
  const { paseo, getWorkspaces, getTerminals, toast } = options;

  let workspaceId = options.workspaceId;
  if (!workspaceId && getWorkspaces) {
    const refs = getWorkspaces();
    const match =
      refs.find((ref) => !options.hostId || ref.hostId === options.hostId) ?? refs[0];
    workspaceId = match?.id;
  }
  if (!workspaceId) {
    const list = await paseo.workspaces.list();
    workspaceId =
      list.entries.find((ws) => !ws.archivingAt && !ws.background)?.id ?? list.entries[0]?.id;
  }
  if (!workspaceId) {
    toast?.error("No workspace available to open Antigravity terminal.");
    return;
  }

  const term = await paseo.terminals.create({
    workspaceId,
    name: "Antigravity /usage",
    command: "agy",
    args: [],
  });

  // Focus the new terminal as soon as useTerminals() receives its TerminalRef.
  void waitForTerminalRef(getTerminals, term.id, 4000).then((ref) => {
    if (ref) {
      paseo.terminals.ref(ref).focus();
    }
  });

  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const snap = await term.capture({ stripAnsi: true });
      const text =
        typeof snap === "string"
          ? snap
          : (snap as { output?: string; text?: string }).output ??
            (snap as { text?: string }).text ??
            "";
      if (isAgyPromptReady(text)) {
        ready = true;
        break;
      }
    } catch {
      // Ignore transient capture errors while PTY initializes.
    }
    await delay(350);
  }

  if (!ready) {
    await delay(500);
  }
  term.sendKeys(["/usage", "Enter"]);
}
