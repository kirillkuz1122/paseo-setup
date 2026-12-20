"""Stdio MCP server exposing Hermes Agent (DeepSeek V4.1 Flash max reasoning) as a hub to other agents."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from mcp.server.mcpserver import MCPServer

SERVER_INSTRUCTIONS = (
    "Hermes Hub MCP: delegate autonomous tasks or parallel batch work to the local Hermes Agent running "
    "on unlimited DeepSeek V4.1 Flash (max reasoning) or DeepSeek V4.1 Flash. "
    "Hermes sessions have access to shell, files, server MD memory (~/.agents/memory/), ds-context, and delegate_task."
)

mcp = MCPServer(
    name="hermes-hub",
    title="Hermes Agent Hub (DeepSeek V4.1 Flash)",
    description="Delegate autonomous tasks and parallel swarms to local Hermes Agent on unlimited DeepSeek.",
    instructions=SERVER_INSTRUCTIONS,
)

HERMES_BIN = str(Path.home() / ".local" / "bin" / "hermes")


async def _run_hermes_oneshot(
    *,
    prompt: str,
    cwd: str | None = None,
    model: str | None = None,
    reasoning: str = "max",
    timeout_seconds: int = 300,
) -> dict[str, Any]:
    cmd = [HERMES_BIN, "-z", prompt, "--reasoning", reasoning, "--accept-hooks"]
    if model:
        cmd.extend(["--model", model])
    if cwd:
        cmd.extend(["--in", str(Path(cwd).expanduser().resolve())])

    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout_seconds)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.communicate()
        return {"ok": False, "returncode": -1, "output": f"Timed out after {timeout_seconds}s"}

    stdout = stdout_b.decode("utf-8", errors="replace").strip()
    stderr = stderr_b.decode("utf-8", errors="replace").strip()
    if proc.returncode != 0:
        return {
            "ok": False,
            "returncode": proc.returncode,
            "output": stdout or stderr or f"hermes exited with {proc.returncode}",
        }
    return {"ok": True, "returncode": 0, "output": stdout}


@mcp.tool(
    description=(
        "Run an autonomous Hermes Agent session on unlimited DeepSeek V4.1 Flash (default, max reasoning) "
        "or DeepSeek V4.1 Flash. Great for delegating routine coding, scripts, research, audits, or sub-tasks "
        "without burning Claude/Codex quota."
    )
)
async def hermes_run(
    prompt: str,
    cwd: str | None = None,
    model: str = "deepseek-v4.1-flash",
    reasoning_effort: str = "max",
    timeout_seconds: int = 300,
) -> str:
    res = await _run_hermes_oneshot(
        prompt=prompt,
        cwd=cwd,
        model=model,
        reasoning=reasoning_effort,
        timeout_seconds=min(max(30, timeout_seconds), 900),
    )
    prefix = f"[hermes-hub | {model} | reasoning={reasoning_effort} | rc={res['returncode']}]"
    return f"{prefix}\n\n{res['output']}"


@mcp.tool(
    description=(
        "Spawn multiple parallel Hermes Agent sessions on unlimited DeepSeek V4.1 Flash (max reasoning) "
        "for bulk routine tasks (e.g. refactoring, tests, docs, audits across independent items)."
    )
)
async def hermes_spawn_parallel(
    prompts: list[str],
    cwd: str | None = None,
    model: str = "deepseek-v4.1-flash",
    reasoning_effort: str = "max",
    max_concurrency: int = 4,
    timeout_seconds: int = 300,
) -> str:
    if not prompts:
        return "[hermes-hub] No prompts provided."
    sem = asyncio.Semaphore(min(max(1, max_concurrency), 6))

    async def _worker(idx: int, task_prompt: str) -> str:
        async with sem:
            res = await _run_hermes_oneshot(
                prompt=task_prompt,
                cwd=cwd,
                model=model,
                reasoning=reasoning_effort,
                timeout_seconds=min(max(30, timeout_seconds), 900),
            )
            status = "OK" if res["ok"] else f"ERR(rc={res['returncode']})"
            return f"### Worker #{idx + 1} [{status}]\n{res['output']}"

    results = await asyncio.gather(*[_worker(i, p) for i, p in enumerate(prompts[:12])])
    return f"[hermes-hub parallel | {len(results)} workers | {model} | reasoning={reasoning_effort}]\n\n" + "\n\n---\n\n".join(results)


@mcp.tool(description="Check Hermes Agent status (gateway, model, delegation routes, cron).")
async def hermes_status() -> str:
    proc = await asyncio.create_subprocess_exec(
        HERMES_BIN,
        "status",
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=30)
    return (stdout_b.decode("utf-8", errors="replace") + "\n" + stderr_b.decode("utf-8", errors="replace")).strip()


def main() -> None:
    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
