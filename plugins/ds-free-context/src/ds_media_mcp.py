#!/usr/bin/env python3
"""MCP server exposing local ds-free media & prompt tools (Exa search, GigaChat image/ASR, DeepSeek prompt improver)."""
from __future__ import annotations

import base64
import json
import os
import re
import time
from pathlib import Path

import httpx
from mcp.server.mcpserver import MCPServer

DS_FREE_DIR = Path(os.environ.get("DS_FREE_DIR", str(Path.home() / "services" / "ds-free")))
BASE_URL = os.environ.get("DS_FREE_BASE_URL", "http://127.0.0.1:4000").rstrip("/")
SIDECAR_URL = os.environ.get("DS_FREE_SIDECAR_URL", "http://127.0.0.1:4011").rstrip("/")

mcp = MCPServer("ds-free-media")


def _read_secret(name: str) -> str:
    p = DS_FREE_DIR / name
    val = p.read_text(encoding="utf-8").strip()
    if not val:
        raise RuntimeError(f"Empty secret file: {p}")
    return val


def _slugify(text: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:36]
    return cleaned or "image"


@mcp.tool()
def ds_web_search(query: str, max_results: int = 5) -> str:
    """Поиск в интернете через локальный Exa MCP шлюз ds-free (бесплатно, до 10 результатов с URL и фрагментами)."""
    key = _read_secret("sidecar.key")
    limit = max(1, min(10, int(max_results)))
    with httpx.Client(timeout=35.0) as client:
        res = client.post(
            f"{SIDECAR_URL}/search",
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
            json={"query": query, "numResults": limit},
        )
    res.raise_for_status()
    data = res.json()
    results = data.get("results") or []
    if not results:
        return f"По запросу ничего не найдено: {query}"
    out = []
    for i, r in enumerate(results, 1):
        lines = [f"{i}. {r.get('title') or '(без заголовка)'}", f"   URL: {r.get('url') or ''}"]
        if r.get("publishedDate"):
            lines.append(f"   Date: {r['publishedDate']}")
        if r.get("text"):
            lines.append(f"   {str(r['text']).strip()}")
        out.append("\n".join(lines))
    return "\n\n".join(out)


@mcp.tool()
def ds_generate_image(prompt: str, size: str = "", output_path: str = "") -> str:
    """Генерация изображения через локальный GigaChat (gigachat-image). Сохраняет JPEG на диск (~50-75 сек)."""
    key = _read_secret("master.key")
    payload: dict[str, object] = {"model": "gigachat-image", "prompt": prompt}
    if size in ("1792x1024", "1024x1792", "1024x1024"):
        payload["size"] = size
    with httpx.Client(timeout=180.0) as client:
        res = client.post(
            f"{BASE_URL}/v1/images/generations",
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
            json=payload,
        )
    res.raise_for_status()
    data = res.json()
    items = data.get("data") or []
    if not items or not items[0].get("b64_json"):
        raise RuntimeError("ds_generate_image returned no image data")
    item = items[0]
    raw = base64.b64decode(item["b64_json"])
    if output_path:
        out_path = Path(output_path).expanduser()
        if not out_path.is_absolute():
            out_path = Path.cwd() / out_path
    else:
        out_path = Path(os.environ.get("DS_FREE_IMAGES_DIR", str(Path.home() / "ds-free-images"))) / f"{int(time.time())}-{_slugify(prompt)}.jpg"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(raw)
    lines = [f"Saved generated image to: {out_path} ({len(raw)} bytes)"]
    if item.get("revised_prompt"):
        lines.append(f"Model note: {item['revised_prompt']}")
    return "\n".join(lines)


@mcp.tool()
def ds_transcribe_audio(file_path: str, response_format: str = "text") -> str:
    """Транскрибация аудиофайла (mp3, wav, ogg, webm, m4a, flac) через локальный GigaChat ASR."""
    key = _read_secret("sidecar.key")
    p = Path(file_path).expanduser()
    if not p.is_absolute():
        p = Path.cwd() / p
    if not p.exists():
        raise FileNotFoundError(f"Audio file not found: {p}")
    fmt = response_format if response_format in ("json", "text", "verbose_json", "srt", "vtt") else "text"
    with httpx.Client(timeout=180.0) as client:
        with p.open("rb") as f:
            res = client.post(
                f"{SIDECAR_URL}/v1/audio/transcriptions",
                headers={"Authorization": f"Bearer {key}"},
                data={"model": "whisper-1", "response_format": fmt},
                files={"file": (p.name, f)},
            )
    res.raise_for_status()
    if "application/json" in (res.headers.get("content-type") or ""):
        body = res.json()
        return str(body.get("text") or json.dumps(body, ensure_ascii=False))
    return res.text


@mcp.tool()
def ds_improve_prompt(text: str, spoken_text: str = "") -> str:
    """Очищает диктовку и улучшает промпт через DeepSeek V4.1 Flash (max reasoning), исправляя IT-термины и структуру."""
    key = _read_secret("master.key")
    system_prompt = (
        "Ты редактор промптов и голосовой диктовки для ИИ-агента на русском языке. "
        "Убери слова-паразиты, повторы и самоисправления; исправь искажённые IT-термины "
        "(типсик→DeepSeek, пасео/PA→Paseo, хермес→Hermes, кьюбит/qBittorrent 2.0→Qubite 2.0, "
        "эмсипи→MCP, гит→git, промт→промпт, пул реквест→PR, тайпскрипт→TypeScript). "
        "Сделай промпт чётким, структурированным и готовым к отправке, не добавляя выдуманных требований. "
        "Верни ТОЛЬКО готовый текст промпта без пояснений."
    )
    user_content = text if not spoken_text else f"Текущий текст:\n{text}\n\nНовая диктовка:\n{spoken_text}"
    with httpx.Client(timeout=120.0) as client:
        res = client.post(
            f"{BASE_URL}/v1/chat/completions",
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
            json={
                "model": "deepseek-v4.1-flash",
                "messages": [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_content},
                ],
                "temperature": 0.1,
                "max_tokens": 32000,
                "reasoning_effort": "max",
            },
        )
    res.raise_for_status()
    data = res.json()
    return (data.get("choices", [{}])[0].get("message", {}).get("content") or "").strip()


if __name__ == "__main__":
    mcp.run()
