#!/usr/bin/env python3
"""Weekly Friday Night Audit powered by unlimited DeepSeek V4.1 Flash.

Collects safe server, git, rules, and corrections telemetry, asks DeepSeek V4.1 Flash
for concrete improvement proposals, and writes JSON + Markdown reports for the
interactive Audit Cart UI.
"""

from __future__ import annotations

import asyncio
import datetime as dt
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, os.environ.get("DS_FREE_CONTEXT_DIR", str(Path.home() / "plugins" / "ds-free-context")))

from ds_context.client import DeepSeekClient, extract_json_payload  # noqa: E402

AUDITS_DIR = Path.home() / ".agents" / "audits"
MEMORY_DIR = Path.home() / ".agents" / "memory"
RULES_FILE = Path.home() / ".agents" / "SERVER_RULES.md"

REPOS_TO_CHECK = [
    Path.home() / "qubite-dev",
    Path.home() / "plugins" / "ds-free-context",
    Path.home() / "plugins" / "ds-free-tools",
    Path.home() / "services" / "ds-free",
]

AUDIT_SYSTEM_PROMPT = """Ты проводишь еженедельный ночной пятничный аудит Linux-сервера и агентной среды Кирилла.
Проанализируй сводку (коммиты за неделю, поправки из corrections.md, размер и актуальность правил/памяти, состояние сервисов, диск/ОЗУ).
Верни СТРОГО валидный JSON без лишнего текста:
{
  "summary": "2-4 коротких предложения по-русски: что в порядке и на что обратить внимание.",
  "items": [
    {
      "id": "AUD-01",
      "category": "Безопасность | Сервисы | Правила и память | Автоматизация | Качество кода",
      "title": "Короткое понятное название улучшения (до 70 символов)",
      "why": "Зачем это нужно и что именно нашли (1-2 предложения)",
      "impact": "high | medium | low",
      "risk": "low | medium | high",
      "apply_prompt": "Чёткое самодостаточное задание для Hermes/агента, что именно сделать и как проверить, если Кирилл добавит этот пункт в корзину и нажмёт Установить."
    }
  ]
}
Правила:
- Предложи 6-10 реальных, конкретных и безопасных пунктов (никаких выдуманных файлов и никаких опасных команд).
- Обязательно разбери поправки из corrections.md, если есть незакрытые.
- Пиши по-русски, простыми словами.
"""


def _run_cmd(cmd: list[str], timeout: int = 10) -> str:
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
        return (proc.stdout or proc.stderr or "").strip()
    except Exception as exc:
        return f"(error: {exc})"


def _collect_snapshot() -> dict[str, Any]:
    git_logs: dict[str, str] = {}
    for repo in REPOS_TO_CHECK:
        if (repo / ".git").exists():
            log = _run_cmd(
                ["git", "-C", str(repo), "log", "--since=7 days ago", "--oneline", "-n", "25"]
            )
            status = _run_cmd(["git", "-C", str(repo), "status", "--short"])
            git_logs[str(repo)] = f"Recent commits:\n{log or '(none)'}\nWorking tree:\n{status[:800] or '(clean)'}"

    memory_stats: dict[str, int] = {}
    if MEMORY_DIR.exists():
        for p in sorted(MEMORY_DIR.glob("*.md")):
            memory_stats[p.name] = len(p.read_text(encoding="utf-8", errors="replace").splitlines())

    corrections = ""
    corr_path = MEMORY_DIR / "corrections.md"
    if corr_path.exists():
        corrections = corr_path.read_text(encoding="utf-8", errors="replace")[:4000]

    rules_lines = (
        len(RULES_FILE.read_text(encoding="utf-8", errors="replace").splitlines())
        if RULES_FILE.exists()
        else 0
    )

    services = _run_cmd(
        [
            "systemctl",
            "--user",
            "list-units",
            "--type=service",
            "--all",
            "--no-pager",
            "--plain",
        ]
    )
    disk = _run_cmd(["df", "-h", "/"])
    mem = _run_cmd(["free", "-h"])

    return {
        "generated_at_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
        "rules_file_lines": rules_lines,
        "memory_file_lines": memory_stats,
        "corrections_md": corrections,
        "git_repos": git_logs,
        "systemd_user_services": services[:3000],
        "disk": disk,
        "memory": mem,
    }


def _render_markdown(report: dict[str, Any]) -> str:
    lines = [
        f"# Пятничный аудит — {report['date']}",
        "",
        report.get("summary", ""),
        "",
        "## Предложения для корзины",
        "",
    ]
    for item in report.get("items", []):
        lines.append(
            f"- **{item.get('id')} [{item.get('category')}] {item.get('title')}** "
            f"(impact: `{item.get('impact')}`, risk: `{item.get('risk')}`)"
        )
        lines.append(f"  - {item.get('why')}")
    return "\n".join(lines) + "\n"


async def run_audit(model: str = "deepseek-v4.1-flash") -> Path:
    AUDITS_DIR.mkdir(parents=True, exist_ok=True)
    snapshot = _collect_snapshot()
    today = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d")

    async with DeepSeekClient(default_model=model) as ds:
        res = await ds.complete(
            system=AUDIT_SYSTEM_PROMPT,
            user=f"Сводка сервера для пятничного аудита:\n\n{json.dumps(snapshot, ensure_ascii=False, indent=2)}",
            model=model,
            reasoning_effort="max",
        )

    parsed = extract_json_payload(res.content)
    items = parsed.get("items") if isinstance(parsed, dict) else []
    report = {
        "id": today,
        "date": today,
        "generated_at_utc": snapshot["generated_at_utc"],
        "model": res.model,
        "summary": str(parsed.get("summary") or "Аудит завершён."),
        "items": items if isinstance(items, list) else [],
        "applied_ids": [],
    }

    json_path = AUDITS_DIR / f"{today}.json"
    if json_path.exists():
        try:
            old = json.loads(json_path.read_text(encoding="utf-8"))
            report["applied_ids"] = old.get("applied_ids") or []
        except Exception:
            pass

    json_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    (AUDITS_DIR / "latest.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    (AUDITS_DIR / f"{today}.md").write_text(_render_markdown(report), encoding="utf-8")

    # Best-effort Telegram notification via Hermes if configured
    msg = (
        f"Пятничный аудит ({today}) готов ({len(report['items'])} предложений).\n"
        f"{report['summary']}\n"
        f"Открыть корзину улучшений: {os.environ.get('FRIDAY_AUDIT_URL', 'http://127.0.0.1:9127/')}"
    )
    subprocess.run(
        [os.environ.get("HERMES_BIN", str(Path.home() / ".local" / "bin" / "hermes")), "send", "--platform", "telegram", msg],
        capture_output=True,
        timeout=20,
        check=False,
    )
    return json_path


if __name__ == "__main__":
    out = asyncio.run(run_audit())
    print(f"Audit written to: {out}")
