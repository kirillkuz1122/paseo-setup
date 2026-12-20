#!/usr/bin/env python3
"""Выгружает и архивирует idle-агентов Paseo, неактивных дольше заданного порога."""

from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
import subprocess
import sys

PASEO_BIN = os.environ.get("PASEO_BIN", os.path.expanduser("~/.local/bin/paseo"))
DEFAULT_HOURS = 48


def parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    if ts.endswith("Z"):
        ts = ts[:-1] + "+00:00"
    return datetime.fromisoformat(ts)


def last_activity(agent: dict) -> datetime | None:
    candidates = [
        parse_iso(agent.get("updatedAt")),
        parse_iso(agent.get("lastUserMessageAt")),
        parse_iso(agent.get("createdAt")),
    ]
    valid = [dt for dt in candidates if dt is not None]
    return max(valid) if valid else None


def run_paseo(args: list[str]) -> str:
    env = os.environ.copy()
    extra = f"{os.path.expanduser('~/.local/bin')}:{os.path.expanduser('~/.npm-global/bin')}"
    env["PATH"] = f"{extra}:{env.get('PATH', '')}"
    proc = subprocess.run(
        [PASEO_BIN, *args],
        check=True,
        capture_output=True,
        text=True,
        env=env,
        timeout=30,
    )
    return proc.stdout


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hours", type=float, default=DEFAULT_HOURS, help="Порог неактивности в часах")
    parser.add_argument("--dry-run", action="store_true", help="Только показать кандидатов без архивации")
    args = parser.parse_args()

    try:
        raw = run_paseo(["agent", "ls", "--json"])
        agents = json.loads(raw)
    except Exception as exc:
        print(f"[paseo-idle-unload] Ошибка получения списка агентов: {exc}", file=sys.stderr)
        return 1

    cutoff = datetime.now(timezone.utc) - timedelta(hours=args.hours)
    running_ids = {a.get("id") for a in agents if a.get("status") == "running"}

    archived = 0
    for agent in agents:
        if agent.get("status") != "idle":
            continue
        if agent.get("archivedAt") is not None:
            continue
        if (agent.get("backgroundWork") or {}).get("count", 0) > 0:
            continue
        parent_id = agent.get("parentAgentId")
        if parent_id and parent_id in running_ids:
            continue

        activity = last_activity(agent)
        if activity is None or activity > cutoff:
            continue

        agent_id = agent.get("id")
        short_id = agent.get("shortId") or str(agent_id)[:7]
        name = (agent.get("name") or "").replace("\n", " ")[:60]

        if args.dry_run:
            print(f"[dry-run] {short_id} ({agent.get('provider')}) last={activity.isoformat()} | {name}")
            archived += 1
            continue

        try:
            run_paseo(["agent", "archive", str(agent_id)])
            print(f"[paseo-idle-unload] archived {short_id} ({agent.get('provider')}) last={activity.isoformat()} | {name}")
            archived += 1
        except Exception as exc:
            print(f"[paseo-idle-unload] Ошибка архивации {short_id}: {exc}", file=sys.stderr)

    print(f"[paseo-idle-unload] Готово: обработано {archived}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
