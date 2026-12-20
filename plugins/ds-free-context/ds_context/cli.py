"""CLI interface for ds-free-context (used by scripts and Paseo plugin bridge)."""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import Any

from .client import DEFAULT_MODEL
from .engine import ask_project, index_project, read_file_context, review_diff, scan_files, summarize_log


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="ds-context-cli", description="DeepSeek context reader CLI")
    parser.add_argument("--json", action="store_true", help="Print JSON output {ok, text}")
    sub = parser.add_subparsers(dest="command", required=True)

    p_read = sub.add_parser("read", help="Extract targeted context from a single file")
    p_read.add_argument("--file-path", required=True)
    p_read.add_argument("--query", required=True)
    p_read.add_argument("--mode", choices=["extract", "locate", "summary"], default="extract")
    p_read.add_argument("--start-line", type=int)
    p_read.add_argument("--end-line", type=int)
    p_read.add_argument("--model", default=DEFAULT_MODEL)
    p_read.add_argument("--cwd")

    p_scan = sub.add_parser("scan", help="Parallel Map-Reduce scan across multiple files")
    p_scan.add_argument("--query", required=True)
    p_scan.add_argument("--root-dir")
    p_scan.add_argument("--paths", nargs="*")
    p_scan.add_argument("--glob")
    p_scan.add_argument("--grep")
    p_scan.add_argument("--max-files", type=int, default=25)
    p_scan.add_argument("--model", default=DEFAULT_MODEL)
    p_scan.add_argument("--cwd")

    p_idx = sub.add_parser("index", help="Build or incrementally update the project card index")
    p_idx.add_argument("--root-dir")
    p_idx.add_argument("--force", action="store_true")
    p_idx.add_argument("--max-files", type=int, default=250)
    p_idx.add_argument("--model", default=DEFAULT_MODEL)
    p_idx.add_argument("--cwd")

    p_ask = sub.add_parser("ask", help="Query the project index and verify against live files")
    p_ask.add_argument("--query", required=True)
    p_ask.add_argument("--root-dir")
    p_ask.add_argument("--no-refresh", action="store_true")
    p_ask.add_argument("--no-verify", action="store_true")
    p_ask.add_argument("--max-verify-files", type=int, default=10)
    p_ask.add_argument("--max-files", type=int, default=250)
    p_ask.add_argument("--model", default=DEFAULT_MODEL)
    p_ask.add_argument("--cwd")

    p_log = sub.add_parser("log", help="Compress a large log file into a terse root-cause summary")
    p_log.add_argument("--log-path")
    p_log.add_argument("--log-text")
    p_log.add_argument("--focus", default="Find root cause, failing tests/commands, and exact file:line references.")
    p_log.add_argument("--tail-lines", type=int, default=800)
    p_log.add_argument("--model", default=DEFAULT_MODEL)
    p_log.add_argument("--cwd")

    p_diff = sub.add_parser("diff", help="Optional lightweight pre-commit diff review via DeepSeek V4.1 Flash")
    p_diff.add_argument("--repo-dir")
    p_diff.add_argument("--staged", action="store_true")
    p_diff.add_argument("--model", default="deepseek-v4.1-flash")
    p_diff.add_argument("--cwd")

    return parser


async def _dispatch(args: argparse.Namespace) -> str:
    cwd = Path(args.cwd) if getattr(args, "cwd", None) else None
    if args.command == "read":
        return await read_file_context(
            file_path=args.file_path,
            query=args.query,
            mode=args.mode,
            start_line=args.start_line,
            end_line=args.end_line,
            model=args.model,
            cwd=cwd,
        )
    if args.command == "scan":
        return await scan_files(
            query=args.query,
            root_dir=args.root_dir,
            paths=args.paths,
            glob_pattern=args.glob,
            grep_pattern=args.grep,
            max_files=args.max_files,
            model=args.model,
            cwd=cwd,
        )
    if args.command == "index":
        return await index_project(
            root_dir=args.root_dir,
            force=args.force,
            max_files=args.max_files,
            model=args.model,
            cwd=cwd,
        )
    if args.command == "ask":
        return await ask_project(
            query=args.query,
            root_dir=args.root_dir,
            auto_refresh=not args.no_refresh,
            deep_verify=not args.no_verify,
            max_verify_files=args.max_verify_files,
            max_files=args.max_files,
            model=args.model,
            cwd=cwd,
        )
    if args.command == "log":
        return await summarize_log(
            log_path=args.log_path,
            log_text=args.log_text,
            focus=args.focus,
            tail_lines=args.tail_lines,
            model=args.model,
            cwd=cwd,
        )
    if args.command == "diff":
        return await review_diff(
            repo_dir=args.repo_dir,
            staged_only=args.staged,
            model=args.model,
            cwd=cwd,
        )
    raise ValueError(f"Unknown command: {args.command}")


def main(argv: list[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)
    try:
        output = asyncio.run(_dispatch(args))
        if args.json:
            print(json.dumps({"ok": True, "text": output}, ensure_ascii=False))
        else:
            print(output)
        return 0
    except Exception as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        else:
            print(f"Error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
