import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SmartAction } from "../shared/contracts";
import type { SmartDictationMode, SmartDictationSettings } from "../shared/settings";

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
  const value = (await readFile(full, "utf8")).trim();
  if (!value) {
    throw new Error(`Пустой файл ключа: ${full}`);
  }
  return value;
}

export function encodePcm16ToWav(pcm: Buffer, sampleRate: number): Buffer {
  const headerSize = 44;
  const channels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const wav = Buffer.alloc(headerSize + pcm.length);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + pcm.length, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(byteRate, 28);
  wav.writeUInt16LE(blockAlign, 32);
  wav.writeUInt16LE(bitsPerSample, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(pcm.length, 40);
  pcm.copy(wav, 44);
  return wav;
}

export async function transcribeWithDsFree(wav: Buffer): Promise<string> {
  const sidecarKey = await readSecret("sidecar.key");
  const form = new FormData();
  form.append("model", "whisper-1");
  form.append("response_format", "json");
  form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "dictation.wav");

  const res = await fetch(`${sidecarUrl()}/v1/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${sidecarKey}` },
    body: form,
    signal: AbortSignal.timeout(90_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Ошибка ASR (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = (await res.json()) as { text?: string };
  return (data.text ?? "").trim();
}

function modeDescription(mode: SmartDictationMode): string {
  switch (mode) {
    case "clean":
      return [
        "РЕЖИМ: ТОЛЬКО ОЧИСТКА И САМОИСПРАВЛЕНИЯ.",
        "- Убирай слова-паразиты («ну», «типа», «типо», «короче», «короч», «вот», «эээ», «ммм», «блин», «как бы», «в общем», «ну вот», «и т.д.» в конце обрывков).",
        "- Разрешай самоисправления («сделай X, нет-нет, Y» -> только Y).",
        "- Исправляй транслитные ошибки ASR в IT-терминах и расставляй пунктуацию.",
        "- НЕ переписывай структуру текста и не добавляй новых идей.",
      ].join("\n");
    case "structured":
      return [
        "РЕЖИМ: ЧЁТКОЕ ТЗ ДЛЯ CODING-АГЕНТА.",
        "- Убирай весь разговорный мусор и разрешай самоисправления.",
        "- Превращай поток мыслей в чёткий, плотный, технически точный промпт (при необходимости со списком требований), не теряя ни одной детали автора.",
      ].join("\n");
    case "smart":
    default:
      return [
        "РЕЖИМ: УМНЫЙ РЕДАКТОР ДИКТОВКИ.",
        "- Вырезай слова-паразиты («ну», «типа», «типо», «короче», «короч», «вот», «ээ», «как бы», «я хз», «типа того», «и т.д.» как мусорная концовка) и заикания.",
        "- Разрешай самоисправления внутри фразы («исправь это, нет, нет, не это, а то» / «сделай синей, ой нет, зелёной» / «в докере, нет-нет, не в докере, а в сервисе systemd» -> оставляй ТОЛЬКО конечное решение, отменённый вариант X не пиши даже в скобках).",
        "- Сохраняй естественный прямой стиль автора (без воды и канцелярита), но делай формулировку чёткой и удобной для coding-агента.",
      ].join("\n");
  }
}

function buildSystemPrompt(settings: SmartDictationSettings): string {
  const parts = [
    "Ты — невидимый редактор текста/промптов перед отправкой coding-агенту (в Paseo). Ты НЕ отвечаешь на вопросы из текста, НЕ здороваешься и НЕ комментируешь задачу — ты ТОЛЬКО формируешь итоговый текст для поля ввода.",
    "",
    modeDescription(settings.mode),
    "",
    "НОРМАЛИЗАЦИЯ IT-ТЕРМИНОВ ИЗ РУССКОГО ASR:",
    "- «докер» -> Docker, «систем ди» -> systemd, «кэнди»/«канди» -> Caddy, «энджинкс» -> nginx, «пасео»/«по сео» -> Paseo, «дипсик» -> DeepSeek, «гигачат» -> GigaChat, «икса» -> Exa, «мсп»/«эмсипи» -> MCP, «реддис» -> Redis, «постгрес» -> PostgreSQL, «гит» -> Git, «хотфикс»/«ход» -> hotfix, «пайтест»/«пайте» -> pytest, «бэд гейтевей» -> 502 Bad Gateway, «апи слэш в один слэш ...» -> /api/v1/...",
    "- Если слышны явные сленговые/голосовые названия моделей или инструментов, пиши их аккуратно и понятно.",
    "",
    "РАБОТА С УЖЕ ИМЕЮЩИМСЯ ЧЕРНОВИКОМ (`currentPrompt`):",
    "1. Если `currentPrompt` пустой: верни очищенный/улучшенный текст (`action: \"replace\"`).",
    "2. Если `currentPrompt` НЕ пустой, проверь, является ли новая голосовая фраза КОМАНДОЙ ПРАВКИ:",
    "   - Очистка («очисти всё», «сотри всё», «удали всё», «отбой», «забудь»): верни `action: \"clear\"`, `text: \"\"`.",
    "   - Удаление части («удали последнее предложение», «убери про докер»): удали указанную часть из `currentPrompt`, верни `action: \"replace\"`.",
    "   - Замена/исправление («замени X на Y», «не X, а Y», «поправь на ...», «исправь ...»): точечно обнови `currentPrompt`, верни `action: \"replace\"`.",
    "   - Стилистическая команда («улучши промпт», «сделай короче», «сделай структурнее», «оформи списком»): улучши `currentPrompt`, верни `action: \"improve\"`.",
    "   - Замена целиком («напиши заново: ...», «нет, забудь и напиши ...»): замени `currentPrompt` новым текстом, верни `action: \"replace\"`.",
    "   - Продолжение мысли (не команда правки): аккуратно допиши очищенную новую мысль к `currentPrompt` через пробел или с новой строки, сохранив прежний текст (`action: \"append\"`).",
    "3. Если на вход подана прямая задача улучшения текста (без голоса, mode=improve_existing): очисти, исправь опечатки/ASR-искажения, улучши читаемость и верни `action: \"improve\"`.",
    "",
    "ФОРМАТ ОТВЕТА — СТРОГО ОДИН JSON-ОБЪЕКТ (без markdown-обёрток):",
    '{"action":"replace|append|clear|improve","text":"итоговый текст для поля ввода","summary":"очень коротко что сделано, 2-5 слов по-русски"}',
  ];

  if (settings.customGlossary.trim()) {
    parts.push("", `СЛОВАРЬ ПОЛЬЗОВАТЕЛЯ (пиши эти названия точно так):\n${settings.customGlossary.trim()}`);
  }
  if (settings.customInstructions.trim()) {
    parts.push("", `ДОПОЛНИТЕЛЬНЫЕ ПРАВИЛА ПОЛЬЗОВАТЕЛЯ:\n${settings.customInstructions.trim()}`);
  }
  return parts.join("\n");
}

function parseJsonReply(rawContent: string): { action?: string; text?: string; summary?: string } {
  const trimmed = rawContent.trim();
  const unwrapped = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    return JSON.parse(unwrapped) as { action?: string; text?: string; summary?: string };
  } catch {
    const start = unwrapped.indexOf("{");
    const end = unwrapped.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(unwrapped.slice(start, end + 1)) as {
          action?: string;
          text?: string;
          summary?: string;
        };
      } catch {
        // fall through
      }
    }
    return { action: "replace", text: unwrapped, summary: "Очищено DeepSeek" };
  }
}

function normalizeAction(value: string | undefined, fallback: SmartAction): SmartAction {
  if (value === "replace" || value === "append" || value === "clear" || value === "improve" || value === "noop") {
    return value;
  }
  return fallback;
}

export async function editPromptWithDeepSeek(params: {
  settings: SmartDictationSettings;
  currentPrompt: string;
  spokenText?: string;
  modeOverride?: "improve_existing";
}): Promise<{ finalText: string; action: SmartAction; summary: string }> {
  const masterKey = await readSecret("master.key");
  const systemPrompt = buildSystemPrompt(params.settings);
  const userPayload =
    params.modeOverride === "improve_existing"
      ? {
          task: "improve_existing",
          currentPrompt: params.currentPrompt,
        }
      : {
          task: "process_dictation",
          currentPrompt: params.currentPrompt,
          spokenText: params.spokenText ?? "",
        };

  const body: Record<string, unknown> = {
    model: params.settings.model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: JSON.stringify(userPayload) },
    ],
    temperature: 0.1,
    max_tokens: 32000,
    reasoning_effort: "max",
    response_format: { type: "json_object" },
  };

  const res = await fetch(`${baseUrl()}/v1/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${masterKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(90_000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Ошибка DeepSeek (${res.status}): ${text.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  const content = data.choices?.[0]?.message?.content ?? "";
  if (!content.trim()) {
    throw new Error("DeepSeek вернул пустой ответ");
  }

  const parsed = parseJsonReply(content);
  const fallbackAction: SmartAction = params.modeOverride === "improve_existing" ? "improve" : "replace";
  const action = normalizeAction(parsed.action, fallbackAction);
  const finalText = action === "clear" ? "" : typeof parsed.text === "string" ? parsed.text.trim() : "";
  const summary =
    typeof parsed.summary === "string" && parsed.summary.trim()
      ? parsed.summary.trim().slice(0, 60)
      : action === "clear"
        ? "Поле очищено"
        : action === "append"
          ? "Дополнено DeepSeek"
          : action === "improve"
            ? "Улучшено DeepSeek"
            : "Очищено DeepSeek";

  return { finalText, action, summary };
}

export async function testDsFreePipeline(): Promise<{
  ok: boolean;
  sidecarOk: boolean;
  litellmOk: boolean;
  detail: string;
}> {
  let sidecarOk = false;
  let litellmOk = false;
  const details: string[] = [];

  try {
    const res = await fetch(`${sidecarUrl()}/health`, { signal: AbortSignal.timeout(5_000) });
    sidecarOk = res.ok;
    if (!res.ok) details.push(`Sidecar HTTP ${res.status}`);
  } catch (err) {
    details.push(`Sidecar: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const masterKey = await readSecret("master.key");
    const res = await fetch(`${baseUrl()}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${masterKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "deepseek-v4.1-flash",
        messages: [{ role: "user", content: "Reply with: OK" }],
        max_tokens: 16,
        reasoning_effort: "none",
      }),
      signal: AbortSignal.timeout(20_000),
    });
    litellmOk = res.ok;
    if (!res.ok) details.push(`LiteLLM HTTP ${res.status}`);
  } catch (err) {
    details.push(`LiteLLM: ${err instanceof Error ? err.message : String(err)}`);
  }

  const ok = sidecarOk && litellmOk;
  return {
    ok,
    sidecarOk,
    litellmOk,
    detail: ok ? "ASR sidecar (:4011) и DeepSeek (:4000) отвечают" : details.join("; "),
  };
}
