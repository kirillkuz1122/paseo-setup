"""Stdio MCP server exposing DeepSeek context reader and project index tools."""

from __future__ import annotations

from typing import Literal

from mcp.server.mcpserver import MCPServer

from .client import DEFAULT_MODEL
from .engine import ask_project, index_project, read_file_context, review_diff, scan_files, summarize_log

SERVER_INSTRUCTIONS = (
    "DeepSeek context-offloading tools backed by unlimited local ds-free (`deepseek-v4.1-flash` / `deepseek-v4-pro`).\n"
    "When to use:\n"
    "- Use `ds_read_file` for large files (>400 lines), logs, configs, or schemas when you want targeted snippets/line ranges without filling your own context.\n"
    "- Use `ds_scan_files` for parallel Map-Reduce search across 5-40 candidate files.\n"
    "- Use `ds_index_project` / `ds_ask_project` to navigate an unfamiliar codebase via cached incremental File Cards + live file verification.\n"
    "Important: Keep using your native `read_file` for small files (<300 lines) and ALWAYS read cited lines directly before editing a file."
)

mcp = MCPServer(
    name="ds-context",
    title="DeepSeek Context Reader",
    description="Offload heavy file reading, multi-file scans, and project indexing to unlimited local DeepSeek.",
    instructions=SERVER_INSTRUCTIONS,
)


@mcp.tool(
    description=(
        "Read a file via local DeepSeek and extract only the relevant context, line ranges, or summary. "
        "Best for large files (>400 lines), logs, specs, or unfamiliar monoliths. Returns exact L<start>-L<end> "
        "line numbers and verbatim snippets. For small files or right before editing, prefer direct read_file."
    )
)
async def ds_read_file(
    file_path: str,
    query: str,
    mode: Literal["extract", "locate", "summary"] = "extract",
    start_line: int | None = None,
    end_line: int | None = None,
    model: str = DEFAULT_MODEL,
) -> str:
    return await read_file_context(
        file_path=file_path,
        query=query,
        mode=mode,
        start_line=start_line,
        end_line=end_line,
        model=model,
    )


@mcp.tool(
    description=(
        "Scan multiple candidate files in parallel via DeepSeek Map-Reduce to answer a specific question. "
        "Supports explicit `paths`, `glob_pattern`, and regex `grep_pattern` pre-filtering. "
        "Returns findings grouped by `path:Lstart-Lend` with verbatim snippets."
    )
)
async def ds_scan_files(
    query: str,
    root_dir: str | None = None,
    paths: list[str] | None = None,
    glob_pattern: str | None = None,
    grep_pattern: str | None = None,
    max_files: int = 25,
    model: str = DEFAULT_MODEL,
) -> str:
    return await scan_files(
        query=query,
        root_dir=root_dir,
        paths=paths,
        glob_pattern=glob_pattern,
        grep_pattern=grep_pattern,
        max_files=max_files,
        model=model,
    )


@mcp.tool(
    description=(
        "Build or incrementally update a cached semantic index (File Cards + repo_map.md) for a project using DeepSeek. "
        "Only newly added or modified files (tracked by mtime/SHA-256) are sent to DeepSeek. "
        "Index is stored outside the repo in ~/.cache/ds-free-context/ so git status stays clean."
    )
)
async def ds_index_project(
    root_dir: str | None = None,
    force: bool = False,
    max_files: int = 250,
    model: str = DEFAULT_MODEL,
) -> str:
    return await index_project(
        root_dir=root_dir,
        force=force,
        max_files=max_files,
        model=model,
    )


@mcp.tool(
    description=(
        "Ask an architectural or cross-file question about a project. "
        "Auto-refreshes any modified files in the cached File Cards index, selects the most relevant candidate files, "
        "and verifies the answer directly against live disk files with exact `path:Lstart-Lend` citations."
    )
)
async def ds_ask_project(
    query: str,
    root_dir: str | None = None,
    auto_refresh: bool = True,
    deep_verify: bool = True,
    max_verify_files: int = 10,
    model: str = DEFAULT_MODEL,
) -> str:
    return await ask_project(
        query=query,
        root_dir=root_dir,
        auto_refresh=auto_refresh,
        deep_verify=deep_verify,
        max_verify_files=max_verify_files,
        model=model,
    )


@mcp.tool(
    description=(
        "Compress a large build, test, CI, or daemon log (from file path or raw text) into a concise <20-line "
        "root-cause summary with exact file:line citations using unlimited DeepSeek."
    )
)
async def ds_summarize_log(
    log_path: str | None = None,
    log_text: str | None = None,
    focus: str = "Find root cause, failing tests/commands, and exact file:line references.",
    tail_lines: int = 800,
    model: str = DEFAULT_MODEL,
) -> str:
    return await summarize_log(
        log_path=log_path,
        log_text=log_text,
        focus=focus,
        tail_lines=tail_lines,
        model=model,
    )


@mcp.tool(
    description=(
        "Optional lightweight pre-commit git diff review via unlimited DeepSeek V4.1 Flash "
        "(checks bugs, secrets, and broken contracts; does not replace GitHub Codex PR auto-review)."
    )
)
async def ds_review_diff(
    repo_dir: str | None = None,
    staged_only: bool = False,
    model: str = "deepseek-v4.1-flash",
) -> str:
    return await review_diff(
        repo_dir=repo_dir,
        staged_only=staged_only,
        model=model,
    )


def main() -> None:
    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
