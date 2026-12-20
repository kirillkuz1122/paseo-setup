import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { TargetProfile, TransferMode } from "../shared/contracts";

type PaseoApi = PluginHandlerContext["paseo"];

const DS_FREE_DIR = process.env.DS_FREE_DIR?.trim() || path.join(os.homedir(), "services", "ds-free");
const DS_BASE_URL = (process.env.DS_FREE_BASE_URL?.trim() || "http://127.0.0.1:4000").replace(/\/+$/, "");
const DS_MODEL = "deepseek-v4.1-flash";
const TRANSFERS_DIR = "/tmp/paseo-transfers";

const PROVIDER_LABELS: Record<string, string> = {
  codex: "Codex",
  claude: "Claude",
  antigravity: "Antigravity",
  "dsh-pi": "DeepSeek",
  opencode: "OpenCode",
  copilot: "Copilot",
  pi: "Pi",
};

export interface ExtractedMessage {
  role: "user" | "assistant" | "tool";
  text: string;
}

export async function readAvailableProfiles(paseo: PaseoApi): Promise<TargetProfile[]> {
  const availableProviders = new Set<string>();
  try {
    const provList = await paseo.providers.listAvailable();
    const list = (provList as { providers?: Array<{ id?: string; provider?: string; enabled?: boolean; available?: boolean; status?: string }> }).providers ?? [];
    for (const p of list) {
      const pid = p.id || p.provider;
      const isAvail = p.status ? p.status === "available" : p.available !== false;
      if (pid && p.enabled !== false && isAvail) {
        availableProviders.add(pid);
      }
    }
  } catch {
    // fallback: allow standard providers
    for (const id of ["codex", "claude", "antigravity", "dsh-pi"]) {
      availableProviders.add(id);
    }
  }

  let rawProfiles: Array<{
    id?: string;
    name?: string;
    provider?: string;
    model?: string;
    modeId?: string | null;
    thinkingOptionId?: string | null;
  }> = [];

  try {
    const cfgRes = await paseo.config.get();
    const daemon = (cfgRes.config as { daemon?: { agentProfiles?: typeof rawProfiles } })?.daemon;
    if (Array.isArray(daemon?.agentProfiles)) {
      rawProfiles = daemon.agentProfiles;
    }
  } catch {
    // fallback: read ~/.paseo/config.json directly
    try {
      const home = process.env.HOME || os.homedir();
      const parsed = JSON.parse(await readFile(path.join(home, ".paseo", "config.json"), "utf8")) as {
        daemon?: { agentProfiles?: typeof rawProfiles };
      };
      if (Array.isArray(parsed.daemon?.agentProfiles)) {
        rawProfiles = parsed.daemon.agentProfiles;
      }
    } catch {
      rawProfiles = [];
    }
  }

  const profiles: TargetProfile[] = [];
  for (const p of rawProfiles) {
    if (!p.id || !p.provider || !p.model) continue;
    if (availableProviders.size > 0 && !availableProviders.has(p.provider)) continue;
    // Enforce user's DeepSeek rule: never offer deepseek-v4-pro; always v4.1-flash max
    if (p.model.includes("deepseek-v4-pro")) continue;

    const isDeepSeek = p.provider === "dsh-pi" || p.model.includes("deepseek");
    profiles.push({
      id: p.id,
      name: p.name || p.model,
      provider: p.provider,
      providerLabel: PROVIDER_LABELS[p.provider] || p.provider,
      model: p.model,
      modeId: p.modeId ?? null,
      thinkingOptionId: isDeepSeek ? "max" : (p.thinkingOptionId ?? null),
    });
  }

  // Sort nicely by provider group: Codex -> Claude -> Antigravity -> DeepSeek -> others
  const order = ["codex", "claude", "antigravity", "dsh-pi"];
  profiles.sort((a, b) => {
    const ia = order.indexOf(a.provider);
    const ib = order.indexOf(b.provider);
    const ra = ia === -1 ? 99 : ia;
    const rb = ib === -1 ? 99 : ib;
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });

  return profiles;
}

function summarizeToolItem(item: Record<string, unknown>): string | null {
  const name = typeof item.name === "string" ? item.name : typeof item.toolName === "string" ? item.toolName : "";
  const status = typeof item.status === "string" ? item.status : "";
  const err = typeof item.error === "string" ? item.error.slice(0, 200) : "";
  const detail = item.detail && typeof item.detail === "object" ? (item.detail as Record<string, unknown>) : null;
  const cmd = detail && typeof detail.command === "string" ? detail.command.slice(0, 140) : "";
  const filePath =
    (detail && typeof detail.filePath === "string" && detail.filePath) ||
    (detail && typeof detail.path === "string" && detail.path) ||
    "";

  if (!name && !cmd && !filePath) return null;
  const parts = [`[tool:${name || "call"}${status ? ` ${status}` : ""}]`];
  if (filePath) parts.push(filePath);
  if (cmd) parts.push(`$ ${cmd}`);
  if (err) parts.push(`ERROR: ${err}`);
  return parts.join(" ");
}

export async function collectTimelineMessages(paseo: PaseoApi, agentId: string): Promise<ExtractedMessage[]> {
  const page = await paseo.agents.ref(agentId).timeline.refetch({
    direction: "tail",
    limit: 200,
  });

  const out: ExtractedMessage[] = [];
  for (const entry of page.entries) {
    const item = entry.item as Record<string, unknown>;
    if (item.type === "user_message" && typeof item.text === "string" && item.text.trim()) {
      out.push({ role: "user", text: item.text.trim() });
    } else if (item.type === "assistant_message" && typeof item.text === "string" && item.text.trim()) {
      out.push({ role: "assistant", text: item.text.trim() });
    } else if (item.type === "tool_call") {
      const summary = summarizeToolItem(item);
      if (summary) out.push({ role: "tool", text: summary });
    }
  }
  return out;
}

export async function saveTranscriptFile(
  agentId: string,
  title: string,
  sourceLabel: string,
  messages: ExtractedMessage[],
): Promise<string> {
  await mkdir(TRANSFERS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const shortId = agentId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 12);
  const filePath = path.join(TRANSFERS_DIR, `transfer-${stamp}-${shortId}.md`);

  const lines: string[] = [
    `# Транскрипт перенесённой сессии`,
    ``,
    `- **Исходный агент:** ${sourceLabel} (\`${agentId}\`)`,
    `- **Заголовок:** ${title}`,
    `- **Время переноса (UTC):** ${new Date().toISOString()}`,
    `- **Сообщений/событий:** ${messages.length}`,
    ``,
    `---`,
    ``,
  ];

  for (const m of messages) {
    if (m.role === "user") {
      lines.push(`## Пользователь\n\n${m.text}\n`);
    } else if (m.role === "assistant") {
      lines.push(`## Ассистент\n\n${m.text}\n`);
    } else {
      lines.push(`> ${m.text}\n`);
    }
  }

  await writeFile(filePath, lines.join("\n"), "utf8");
  return filePath;
}

function buildCompactInputForDeepSeek(messages: ExtractedMessage[]): string {
  const MAX_TOTAL = 85_000;
  const rendered: string[] = [];
  let total = 0;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    const limit = m.role === "tool" ? 260 : 4000;
    const body = m.text.length > limit ? `${m.text.slice(0, limit)}…` : m.text;
    const tag = m.role === "user" ? "USER" : m.role === "assistant" ? "ASSISTANT" : "TOOL";
    const block = `[${tag}]\n${body}`;
    if (total + block.length > MAX_TOTAL && rendered.length > 0) break;
    total += block.length;
    rendered.unshift(block);
  }
  return rendered.join("\n\n");
}

async function summarizeWithDeepSeek(
  title: string,
  sourceLabel: string,
  targetLabel: string,
  messages: ExtractedMessage[],
): Promise<string> {
  const masterKey = (await readFile(path.join(DS_FREE_DIR, "master.key"), "utf8")).trim();
  const transcriptChunk = buildCompactInputForDeepSeek(messages);

  const systemPrompt = [
    "Ты делаешь точный технический Handoff (передачу эстафеты) при переносе рабочей сессии пользователя Кирилла из одного ИИ-агента в другой.",
    "Задача — сжать историю диалога так, чтобы новый агент мгновенно продолжил работу без потери контекста и без переспрашивания уже решённого.",
    "НИКОГДА не включай секреты, пароли, токены, API-ключи (заменяй на <REDACTED>).",
    "Не выдумывай факты, которых нет в истории. Опирайся строго на факты из переписки.",
    "Формат ответа на русском языке (структурированный Markdown, до ~900 слов):",
    "### 1. Цель задачи",
    "### 2. Что уже сделано и проверено",
    "### 3. Принятые решения и ограничения пользователя",
    "### 4. Ключевые и изменённые файлы / сервисы / команды (точные пути)",
    "### 5. Нерешённое / на чём остановились / последняя ошибка",
    "### 6. Следующий шаг",
  ].join("\n");

  const res = await fetch(`${DS_BASE_URL}/v1/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${masterKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: DS_MODEL,
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: `Заголовок сессии: ${title}\nОткуда: ${sourceLabel}\nКуда: ${targetLabel}\n\nИстория переписки:\n${transcriptChunk}`,
        },
      ],
      temperature: 0.1,
      max_tokens: 32000,
      reasoning_effort: "max",
    }),
    signal: AbortSignal.timeout(120_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`DeepSeek HTTP ${res.status}: ${errText.slice(0, 250)}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  const content = data.choices?.[0]?.message?.content?.trim() || "";
  if (!content) {
    throw new Error("DeepSeek вернул пустой handoff");
  }
  return content;
}

function buildRawExcerpt(messages: ExtractedMessage[], maxChatMessages = 12): string {
  const chatOnly = messages.filter((m) => m.role !== "tool").slice(-maxChatMessages);
  if (chatOnly.length === 0) return "(в исходной сессии пока нет сообщений)";
  return chatOnly
    .map((m) => {
      const who = m.role === "user" ? "**Кирилл:**" : "**Агент:**";
      const text = m.text.length > 2200 ? `${m.text.slice(0, 2200)}…` : m.text;
      return `${who}\n${text}`;
    })
    .join("\n\n---\n\n");
}

export async function buildHandoffPrompt(params: {
  title: string;
  sourceLabel: string;
  targetLabel: string;
  mode: TransferMode;
  messages: ExtractedMessage[];
  transcriptPath: string;
  note: string;
}): Promise<{ prompt: string; usedSmart: boolean; fallbackReason?: string }> {
  const lastUserMsgs = params.messages
    .filter((m) => m.role === "user")
    .slice(-2)
    .map((m, idx) => `${idx + 1}. ${m.text.slice(0, 1000)}`);

  let body = "";
  let usedSmart = false;
  let fallbackReason: string | undefined;

  if (params.mode === "smart" && params.messages.length > 0) {
    try {
      body = await summarizeWithDeepSeek(
        params.title,
        params.sourceLabel,
        params.targetLabel,
        params.messages,
      );
      usedSmart = true;
    } catch (err) {
      fallbackReason = err instanceof Error ? err.message : String(err);
      body = buildRawExcerpt(params.messages, 14);
    }
  } else {
    body = buildRawExcerpt(params.messages, 14);
  }

  const trimmedNote = params.note.trim();
  const sections: string[] = [
    `# Перенос сессии (${params.sourceLabel} → ${params.targetLabel})`,
    ``,
    `Эта сессия перенесена из **${params.sourceLabel}** («${params.title}»).`,
    `Полный сырой транскрипт диалога сохранён в файле: \`${params.transcriptPath}\` (если понадобятся точные детали, прочитай его через \`ds_read_file\` или \`read_file\`).`,
    ``,
    usedSmart
      ? `## Сжатый контекст (подготовлен DeepSeek V4.1 Flash max)\n\n${body}`
      : `## Последние сообщения исходной сессии${fallbackReason ? ` (фолбэк: ${fallbackReason})` : ""}\n\n${body}`,
  ];

  if (usedSmart && lastUserMsgs.length > 0) {
    sections.push("", "## Последние сообщения Кирилла дословно", ...lastUserMsgs);
  }

  if (trimmedNote) {
    sections.push(
      "",
      "## Новая инструкция от Кирилла (выполняй сразу)",
      trimmedNote,
    );
  } else {
    sections.push(
      "",
      "## Что сделать сейчас",
      "Кратко (в 2–4 строках) подтверди, что контекст принят, назови текущий этап и предложи следующий шаг — но НЕ делай крупных правок и не запускай тяжёлые команды, пока Кирилл не даст следующую команду.",
    );
  }

  return { prompt: sections.join("\n"), usedSmart, fallbackReason };
}
