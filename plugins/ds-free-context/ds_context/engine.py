"""Core DeepSeek context extraction, parallel scan, and incremental project index."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from .client import DEFAULT_MODEL, DeepSeekClient, extract_json_payload
from .files import (
    chunk_lines,
    discover_target_files,
    file_sha256,
    find_git_root,
    list_project_files,
    read_text_file,
    resolve_path,
)

ReadMode = Literal["extract", "locate", "summary"]

CACHE_BASE_DIR = Path.home() / ".cache" / "ds-free-context"

_READ_SYSTEM_PROMPTS: dict[ReadMode, str] = {
    "extract": (
        "You are a precision code & document context extractor. "
        "Every input line is prefixed with `<line_number>: `. "
        "Extract ONLY what is directly supported by the provided text to answer the caller's query.\n"
        "Rules:\n"
        "- Cite exact line ranges like `L12-L38` matching the numbered lines.\n"
        "- Include short verbatim code/text snippets for key logic instead of vague paraphrasing.\n"
        "- State explicitly if something asked about is NOT present in the provided lines.\n"
        "- Do NOT invent symbol names, behavior, or line numbers."
    ),
    "locate": (
        "You are a fast code locator. Every input line is prefixed with `<line_number>: `. "
        "Return ONLY a compact list of relevant line ranges, symbol names, and 1-line reasons "
        "so the caller can read or edit those exact lines directly.\n"
        "Format each item as: `- L<start>-L<end> | <symbol or section> | <why relevant>`.\n"
        "If nothing matches, say `NOT_FOUND` and explain briefly."
    ),
    "summary": (
        "You are a concise code & document summarizer. Every input line is prefixed with `<line_number>: `. "
        "Produce a structured overview with exact line numbers:\n"
        "1. Purpose (1-2 sentences)\n"
        "2. Key exports / classes / functions / endpoints (with `L<start>-L<end>`)\n"
        "3. External dependencies, state mutations, and side effects\n"
        "4. Important caveats or entrypoints relevant to the query."
    ),
}

_SCAN_MAP_SYSTEM = (
    "You are scanning source files to answer a specific engineering query. "
    "Each file block starts with `=== FILE: <path> ===` and every line is prefixed with `<line_number>: `.\n"
    "Rules:\n"
    "- If NONE of the files in this batch contain relevant information, reply with exactly: NOTHING_RELEVANT\n"
    "- Otherwise, report ONLY verified findings grouped by file, citing exact `path:L<start>-L<end>` "
    "and short verbatim snippets.\n"
    "- Never guess or extrapolate across unseen files."
)

_SCAN_REDUCE_SYSTEM = (
    "You are combining findings from multiple parallel file scans into one clean, grounded answer. "
    "Preserve exact `path:L<start>-L<end>` citations and verbatim snippets, deduplicate overlaps, "
    "and highlight cross-file connections only when directly supported by the findings."
)

_INDEX_BATCH_SYSTEM = (
    "You are indexing source files for a project knowledge map. "
    "For EACH file provided, return a compact JSON object in `{\"files\": [...]}` with keys:\n"
    "- `path`: exact relative path from the file header\n"
    "- `purpose`: 1-2 concise sentences explaining what the file does\n"
    "- `exports`: list of up to 12 key functions/classes/types/routes/constants with line numbers, e.g. `AuthService (L14)`\n"
    "- `deps`: list of up to 10 key imports, internal modules, DB tables, or APIs it calls\n"
    "- `keywords`: list of up to 8 domain/technical keywords\n"
    "Return ONLY valid JSON."
)

_TRIAGE_SYSTEM = (
    "You are a codebase navigator. Given a project's File Cards (path, purpose, exports, deps, keywords) "
    "and a developer's query, select the most relevant files to inspect on disk and sketch the likely flow.\n"
    "Return ONLY valid JSON:\n"
    "{\n"
    '  "candidate_files": ["exact/rel/path1", "..."],\n'
    '  "hypothesized_flow": "Brief explanation of how these files likely connect",\n'
    '  "missing_areas": "Any areas unclear from the cards alone"\n'
    "}"
)


@dataclass(frozen=True)
class ProjectIndexInfo:
    """Metadata and file cards for an indexed repository."""

    root: Path
    cache_dir: Path
    index_path: Path
    repo_map_path: Path
    total_files: int
    newly_indexed: int
    reused_files: int
    removed_files: int
    elapsed_seconds: float
    cards: dict[str, dict[str, Any]]


def _project_cache_dir(root: Path) -> Path:
    digest = hashlib.sha256(str(root.resolve()).encode("utf-8")).hexdigest()[:16]
    return CACHE_BASE_DIR / digest


def _resolve_root(root_dir: str | None, cwd: str | Path | None) -> Path:
    if root_dir:
        base = resolve_path(root_dir, cwd)
        if base.is_file():
            base = base.parent
        return find_git_root(base) or base
    base = Path(cwd).expanduser().resolve() if cwd else Path.cwd().resolve()
    return find_git_root(base) or base


def _rel_path(path: Path, root: Path) -> str:
    try:
        return os.path.relpath(path, root)
    except ValueError:
        return str(path)


async def read_file_context(
    *,
    file_path: str,
    query: str,
    mode: ReadMode = "extract",
    start_line: int | None = None,
    end_line: int | None = None,
    model: str = DEFAULT_MODEL,
    reasoning_effort: str = "max",
    cwd: str | Path | None = None,
) -> str:
    """Extract targeted context, line locations, or a summary from a single file via DeepSeek."""
    t0 = time.monotonic()
    resolved = resolve_path(file_path, cwd)
    fslice = read_text_file(resolved, start_line=start_line, end_line=end_line)

    if fslice.total_lines == 0 or not fslice.content.strip():
        return f"[ds-context] File is empty: {resolved}"

    system_prompt = _READ_SYSTEM_PROMPTS.get(mode, _READ_SYSTEM_PROMPTS["extract"])
    lines = fslice.content.splitlines()
    chunks = chunk_lines(lines, start_line=fslice.start_line, max_chars=110_000, overlap_lines=25)

    async with DeepSeekClient(default_model=model) as ds:
        if len(chunks) == 1:
            user_prompt = (
                f"File: {resolved}\n"
                f"Lines shown: L{fslice.start_line}-L{fslice.end_line} (of {fslice.total_lines} total)\n"
                f"Mode: {mode}\n"
                f"Query: {query}\n\n"
                f"```text\n{chunks[0][2]}\n```"
            )
            res = await ds.complete(
                system=system_prompt,
                user=user_prompt,
                model=model,
                reasoning_effort=reasoning_effort,
            )
            answer = res.content
            used_model = res.model
        else:
            async def _analyze_chunk(idx: int, c_start: int, c_end: int, c_text: str) -> str:
                user_prompt = (
                    f"File: {resolved} (chunk {idx + 1}/{len(chunks)}, L{c_start}-L{c_end} of {fslice.total_lines})\n"
                    f"Query: {query}\n\n"
                    f"```text\n{c_text}\n```"
                )
                r = await ds.complete(
                    system=_SCAN_MAP_SYSTEM if mode == "extract" else system_prompt,
                    user=user_prompt,
                    model=model,
                    reasoning_effort=reasoning_effort,
                )
                return r.content

            parts = await asyncio.gather(
                *[_analyze_chunk(i, s, e, txt) for i, (s, e, txt) in enumerate(chunks)]
            )
            relevant = [
                f"[Chunk L{chunks[i][0]}-L{chunks[i][1]}]\n{p}"
                for i, p in enumerate(parts)
                if p and p.strip() != "NOTHING_RELEVANT"
            ]
            if not relevant:
                answer = f"No sections matching query `{query}` were found in {resolved}."
                used_model = model
            elif len(relevant) == 1:
                answer = relevant[0]
                used_model = model
            else:
                reduced = await ds.complete(
                    system=_SCAN_REDUCE_SYSTEM,
                    user=(
                        f"File: {resolved} ({fslice.total_lines} lines, {len(chunks)} chunks)\n"
                        f"Query: {query}\n"
                        f"Requested mode: {mode}\n\n"
                        + "\n\n".join(relevant)
                    ),
                    model=model,
                    reasoning_effort=reasoning_effort,
                )
                answer = reduced.content
                used_model = reduced.model

    elapsed = time.monotonic() - t0
    header = (
        f"[ds-context | {used_model} | {elapsed:.2f}s | {resolved} "
        f"(L{fslice.start_line}-L{fslice.end_line}/{fslice.total_lines}, {fslice.size_bytes:,} B)]"
    )
    edit_hint = (
        "\n\nNote: Before editing this file, read the cited line range directly with your native read_file tool."
        if mode != "locate"
        else ""
    )
    return f"{header}\n\n{answer}{edit_hint}"


def _pack_file_batches(
    file_entries: list[tuple[str, str]],
    *,
    max_batch_chars: int = 48_000,
    max_files_per_batch: int = 12,
) -> list[list[tuple[str, str]]]:
    """Pack (rel_path, numbered_content) entries into bounded batches."""
    batches: list[list[tuple[str, str]]] = []
    current: list[tuple[str, str]] = []
    current_chars = 0

    for rel, text in file_entries:
        entry_len = len(text) + len(rel) + 40
        if current and (
            current_chars + entry_len > max_batch_chars or len(current) >= max_files_per_batch
        ):
            batches.append(current)
            current = []
            current_chars = 0
        current.append((rel, text))
        current_chars += entry_len

    if current:
        batches.append(current)
    return batches


async def scan_files(
    *,
    query: str,
    root_dir: str | None = None,
    paths: list[str] | None = None,
    glob_pattern: str | None = None,
    grep_pattern: str | None = None,
    max_files: int = 25,
    model: str = DEFAULT_MODEL,
    reasoning_effort: str = "max",
    cwd: str | Path | None = None,
) -> str:
    """Scan multiple candidate files in parallel via DeepSeek Map-Reduce."""
    t0 = time.monotonic()
    root = _resolve_root(root_dir, cwd)
    base_cwd = Path(cwd).expanduser().resolve() if cwd else root
    targets = discover_target_files(
        root_dir=root,
        paths=paths,
        glob_pattern=glob_pattern,
        grep_pattern=grep_pattern,
        max_files=min(max(1, max_files), 60),
        cwd=base_cwd,
    )
    if not targets:
        return (
            f"[ds-context] No matching text files found in {root} "
            f"(paths={paths}, glob={glob_pattern}, grep={grep_pattern})."
        )

    entries: list[tuple[str, str]] = []
    skipped: list[str] = []
    for f in targets:
        rel = _rel_path(f, root)
        try:
            fslice = read_text_file(f, max_bytes=512 * 1024)
            if not fslice.content.strip():
                continue
            block = f"=== FILE: {rel} (lines 1-{fslice.total_lines}) ===\n{fslice.numbered_content}"
            if len(block) > 110_000:
                for idx, (s, e, chunk_txt) in enumerate(
                    chunk_lines(fslice.content.splitlines(), max_chars=95_000, overlap_lines=20)
                ):
                    entries.append(
                        (f"{rel}#chunk{idx + 1}", f"=== FILE: {rel} (lines {s}-{e}) ===\n{chunk_txt}")
                    )
            else:
                entries.append((rel, block))
        except Exception as exc:
            skipped.append(f"{rel}: {exc}")

    if not entries:
        return f"[ds-context] All {len(targets)} candidate files were empty or unreadable: {skipped}"

    batches = _pack_file_batches(entries)

    async with DeepSeekClient(default_model=model) as ds:
        async def _map_batch(batch: list[tuple[str, str]]) -> str:
            joined = "\n\n".join(block for _, block in batch)
            res = await ds.complete(
                system=_SCAN_MAP_SYSTEM,
                user=f"Project root: {root}\nQuery: {query}\n\n{joined}",
                model=model,
                reasoning_effort=reasoning_effort,
            )
            return res.content

        map_results = await asyncio.gather(*[_map_batch(b) for b in batches])
        hits = [r for r in map_results if r and r.strip() != "NOTHING_RELEVANT"]

        if not hits:
            elapsed = time.monotonic() - t0
            return (
                f"[ds-context | {model} | {elapsed:.2f}s | scanned {len(targets)} files in {len(batches)} batches]\n\n"
                f"No relevant matches found for query: `{query}`."
            )

        if len(hits) == 1:
            final_text = hits[0]
        else:
            reduced = await ds.complete(
                system=_SCAN_REDUCE_SYSTEM,
                user=(
                    f"Project root: {root}\n"
                    f"Query: {query}\n"
                    f"Scanned {len(targets)} files across {len(batches)} batches.\n\n"
                    + "\n\n---\n\n".join(hits)
                ),
                model=model,
                reasoning_effort=reasoning_effort,
            )
            final_text = reduced.content

    elapsed = time.monotonic() - t0
    scanned_list = ", ".join(_rel_path(f, root) for f in targets[:15])
    if len(targets) > 15:
        scanned_list += f", ... (+{len(targets) - 15} more)"
    header = (
        f"[ds-context | {model} | {elapsed:.2f}s | scanned {len(targets)} files "
        f"in {len(batches)} parallel batch(es)]\nFiles: {scanned_list}"
    )
    if skipped:
        header += f"\nSkipped: {'; '.join(skipped[:5])}"
    return f"{header}\n\n{final_text}"


def _format_repo_map(root: Path, cards: dict[str, dict[str, Any]]) -> str:
    lines = [f"# Repo Map: {root}", f"Indexed files: {len(cards)}", ""]
    for rel in sorted(cards):
        card = cards[rel]
        purpose = str(card.get("purpose") or "").strip()
        exports = card.get("exports") or []
        deps = card.get("deps") or []
        lines.append(f"## {rel}")
        if purpose:
            lines.append(f"- Purpose: {purpose}")
        if exports:
            lines.append(f"- Exports: {', '.join(str(x) for x in exports[:12])}")
        if deps:
            lines.append(f"- Deps: {', '.join(str(x) for x in deps[:10])}")
        lines.append("")
    return "\n".join(lines)


def _fallback_card(rel: str, fslice_lines: list[str]) -> dict[str, Any]:
    return {
        "path": rel,
        "purpose": f"Text file ({len(fslice_lines)} lines); automatic fallback card.",
        "exports": [],
        "deps": [],
        "keywords": [Path(rel).stem],
    }


async def build_or_refresh_index(
    *,
    root_dir: str | None = None,
    force: bool = False,
    max_files: int = 250,
    model: str = DEFAULT_MODEL,
    cwd: str | Path | None = None,
) -> ProjectIndexInfo:
    """Build or incrementally refresh the cached File Cards index for a project."""
    t0 = time.monotonic()
    root = _resolve_root(root_dir, cwd)
    cache_dir = _project_cache_dir(root)
    cache_dir.mkdir(parents=True, exist_ok=True)
    index_path = cache_dir / "index.json"
    repo_map_path = cache_dir / "repo_map.md"

    existing_records: dict[str, dict[str, Any]] = {}
    if not force and index_path.exists():
        try:
            raw = json.loads(index_path.read_text(encoding="utf-8"))
            existing_records = raw.get("files") or {}
        except Exception:
            existing_records = {}

    project_files = list_project_files(root)[: max(1, max_files)]
    current_rels = {_rel_path(f, root): f for f in project_files}

    removed = [rel for rel in existing_records if rel not in current_rels]
    updated_records: dict[str, dict[str, Any]] = {}
    to_index: list[tuple[str, Path, str, float, int]] = []

    for rel, full_path in current_rels.items():
        try:
            st = full_path.stat()
        except OSError:
            continue
        prev = existing_records.get(rel)
        if (
            not force
            and prev
            and prev.get("mtime_ns") == st.st_mtime_ns
            and prev.get("size") == st.st_size
            and isinstance(prev.get("card"), dict)
        ):
            updated_records[rel] = prev
            continue

        sha = file_sha256(full_path)
        if not force and prev and prev.get("sha256") == sha and isinstance(prev.get("card"), dict):
            updated_records[rel] = {
                **prev,
                "mtime_ns": st.st_mtime_ns,
                "size": st.st_size,
            }
            continue

        to_index.append((rel, full_path, sha, st.st_mtime_ns, st.st_size))

    if to_index:
        batch_entries: list[tuple[str, str]] = []
        meta_by_rel: dict[str, tuple[str, float, int, list[str]]] = {}
        for rel, full_path, sha, mtime_ns, size in to_index:
            try:
                fslice = read_text_file(full_path, max_bytes=512 * 1024)
            except Exception:
                continue
            lines = fslice.content.splitlines()
            meta_by_rel[rel] = (sha, mtime_ns, size, lines)
            # Cap single file excerpt for index card generation to keep batching predictable
            excerpt_lines = lines[:600]
            numbered = "\n".join(f"{i + 1}: {ln}" for i, ln in enumerate(excerpt_lines))
            if len(lines) > 600:
                numbered += f"\n... ({len(lines) - 600} more lines)"
            batch_entries.append((rel, f"=== FILE: {rel} ({len(lines)} lines) ===\n{numbered}"))

        batches = _pack_file_batches(batch_entries, max_batch_chars=26_000, max_files_per_batch=10)

        async with DeepSeekClient(default_model=model) as ds:
            async def _index_batch(batch: list[tuple[str, str]]) -> dict[str, dict[str, Any]]:
                rels_in_batch = [r for r, _ in batch]
                joined = "\n\n".join(txt for _, txt in batch)
                try:
                    res = await ds.complete(
                        system=_INDEX_BATCH_SYSTEM,
                        user=f"Files to index: {json.dumps(rels_in_batch)}\n\n{joined}",
                        model=model,
                        reasoning_effort="max",
                    )
                    parsed = extract_json_payload(res.content)
                    items = parsed.get("files") if isinstance(parsed, dict) else parsed
                    out: dict[str, dict[str, Any]] = {}
                    if isinstance(items, list):
                        for item in items:
                            if isinstance(item, dict) and item.get("path"):
                                p = str(item["path"])
                                out[p] = item
                    return out
                except Exception:
                    return {}

            batch_cards = await asyncio.gather(*[_index_batch(b) for b in batches])

        merged_cards: dict[str, dict[str, Any]] = {}
        for mapping in batch_cards:
            merged_cards.update(mapping)

        for rel, (sha, mtime_ns, size, lines) in meta_by_rel.items():
            card = merged_cards.get(rel) or _fallback_card(rel, lines)
            updated_records[rel] = {
                "sha256": sha,
                "mtime_ns": mtime_ns,
                "size": size,
                "lines": len(lines),
                "card": card,
            }

    cards_only = {rel: rec["card"] for rel, rec in updated_records.items()}
    payload = {
        "version": 1,
        "root": str(root),
        "updated_at": time.time(),
        "model": model,
        "files": updated_records,
    }
    index_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    repo_map_path.write_text(_format_repo_map(root, cards_only), encoding="utf-8")

    elapsed = time.monotonic() - t0
    return ProjectIndexInfo(
        root=root,
        cache_dir=cache_dir,
        index_path=index_path,
        repo_map_path=repo_map_path,
        total_files=len(updated_records),
        newly_indexed=len(to_index),
        reused_files=len(updated_records) - len(to_index),
        removed_files=len(removed),
        elapsed_seconds=elapsed,
        cards=cards_only,
    )


async def index_project(
    *,
    root_dir: str | None = None,
    force: bool = False,
    max_files: int = 250,
    model: str = DEFAULT_MODEL,
    cwd: str | Path | None = None,
) -> str:
    """Public text summary wrapper around build_or_refresh_index."""
    info = await build_or_refresh_index(
        root_dir=root_dir,
        force=force,
        max_files=max_files,
        model=model,
        cwd=cwd,
    )
    return (
        f"[ds-context | index ready in {info.elapsed_seconds:.2f}s]\n"
        f"Project root: {info.root}\n"
        f"Total indexed files: {info.total_files}\n"
        f"Newly indexed: {info.newly_indexed} | Reused (unchanged): {info.reused_files} | Removed: {info.removed_files}\n"
        f"Repo map: {info.repo_map_path}"
    )


def _format_compact_cards(cards: dict[str, dict[str, Any]]) -> list[str]:
    lines: list[str] = []
    for rel in sorted(cards):
        c = cards[rel]
        purpose = str(c.get("purpose") or "").strip()
        exports = ", ".join(str(x) for x in (c.get("exports") or [])[:10])
        deps = ", ".join(str(x) for x in (c.get("deps") or [])[:8])
        keywords = ", ".join(str(x) for x in (c.get("keywords") or [])[:6])
        entry = f"- {rel}: {purpose}"
        if exports:
            entry += f" | exports: [{exports}]"
        if deps:
            entry += f" | deps: [{deps}]"
        if keywords:
            entry += f" | tags: [{keywords}]"
        lines.append(entry)
    return lines


async def ask_project(
    *,
    query: str,
    root_dir: str | None = None,
    auto_refresh: bool = True,
    deep_verify: bool = True,
    max_verify_files: int = 10,
    max_files: int = 250,
    model: str = DEFAULT_MODEL,
    cwd: str | Path | None = None,
) -> str:
    """Query the project index (auto-refreshing changed files) and verify against live disk files."""
    t0 = time.monotonic()
    root = _resolve_root(root_dir, cwd)
    cache_dir = _project_cache_dir(root)
    index_path = cache_dir / "index.json"

    refresh_note = ""
    if auto_refresh or not index_path.exists():
        info = await build_or_refresh_index(
            root_dir=str(root),
            force=False,
            max_files=max_files,
            model=model,
            cwd=cwd,
        )
        cards = info.cards
        refresh_note = (
            f"index={info.total_files} files "
            f"(+{info.newly_indexed} updated, {info.reused_files} cached)"
        )
    else:
        raw = json.loads(index_path.read_text(encoding="utf-8"))
        cards = {rel: rec["card"] for rel, rec in (raw.get("files") or {}).items()}
        refresh_note = f"index={len(cards)} files (cached)"

    if not cards:
        return f"[ds-context] Project index is empty for {root}."

    card_lines = _format_compact_cards(cards)
    card_chunks: list[str] = []
    cur: list[str] = []
    cur_len = 0
    for ln in card_lines:
        if cur and cur_len + len(ln) > 95_000:
            card_chunks.append("\n".join(cur))
            cur = []
            cur_len = 0
        cur.append(ln)
        cur_len += len(ln) + 1
    if cur:
        card_chunks.append("\n".join(cur))

    async with DeepSeekClient(default_model=model) as ds:
        async def _triage(chunk_text: str) -> dict[str, Any]:
            res = await ds.complete(
                system=_TRIAGE_SYSTEM,
                user=(
                    f"Project root: {root}\n"
                    f"Pick up to {max_verify_files} candidate files.\n"
                    f"Query: {query}\n\n"
                    f"File Cards:\n{chunk_text}"
                ),
                model=model,
                reasoning_effort="max",
            )
            try:
                parsed = extract_json_payload(res.content)
                return parsed if isinstance(parsed, dict) else {}
            except Exception:
                return {"hypothesized_flow": res.content, "candidate_files": []}

        triage_results = await asyncio.gather(*[_triage(c) for c in card_chunks])

    candidate_paths: list[str] = []
    seen_paths: set[str] = set()
    flows: list[str] = []
    for tr in triage_results:
        flow = str(tr.get("hypothesized_flow") or "").strip()
        if flow:
            flows.append(flow)
        for p in tr.get("candidate_files") or []:
            ps = str(p).strip()
            if ps in cards and ps not in seen_paths:
                seen_paths.add(ps)
                candidate_paths.append(ps)

    candidate_paths = candidate_paths[: max(1, min(max_verify_files, 20))]

    if not deep_verify or not candidate_paths:
        elapsed = time.monotonic() - t0
        return (
            f"[ds-context | {model} | {elapsed:.2f}s | {refresh_note}]\n"
            f"Candidate files: {', '.join(candidate_paths) or 'none'}\n\n"
            + "\n\n".join(flows)
        )

    verified = await scan_files(
        query=query,
        root_dir=str(root),
        paths=candidate_paths,
        max_files=len(candidate_paths),
        model=model,
        cwd=root,
    )
    elapsed = time.monotonic() - t0
    flow_summary = "\n".join(flows) if flows else "(none)"
    return (
        f"[ds-context ask_project | {model} | {elapsed:.2f}s | {refresh_note} | verified {len(candidate_paths)} files]\n"
        f"Index hypothesis: {flow_summary}\n\n"
        f"{verified}"
    )


_LOG_SUMMARY_SYSTEM = (
    "You are a terse build/test/runtime log analyzer. "
    "Given a numbered log excerpt, extract ONLY:\n"
    "1. Root cause(s) in 1-3 bullet points\n"
    "2. Exact failing files/tests/lines (`file:line` and log `L<n>`)\n"
    "3. First actionable error message verbatim (short)\n"
    "4. Concrete next step to fix. Keep the whole reply under 20 lines."
)

_DIFF_REVIEW_SYSTEM = (
    "You are a fast pre-commit code reviewer. Review the git diff for:\n"
    "- Actual bugs, edge cases, race conditions, broken error handling\n"
    "- Accidental secrets, tokens, .env, debug leftovers\n"
    "- Broken types/contracts or missing cleanup\n"
    "Rules: Be concise, cite `file:line`, list ONLY real issues (no nitpicks). "
    "If clean, say `LGTM — no blocking issues found.`"
)


async def summarize_log(
    *,
    log_path: str | None = None,
    log_text: str | None = None,
    focus: str = "Find root cause, failing tests/commands, and exact file:line references.",
    tail_lines: int = 800,
    model: str = DEFAULT_MODEL,
    cwd: str | Path | None = None,
) -> str:
    """Compress large build, test, or daemon logs into a concise root-cause brief via DeepSeek."""
    t0 = time.monotonic()
    source_label = "inline text"
    if log_path:
        resolved = resolve_path(log_path, cwd)
        raw = resolved.read_text(encoding="utf-8", errors="replace")
        source_label = str(resolved)
    elif log_text is not None:
        raw = log_text
    else:
        raise ValueError("Provide either log_path or log_text.")

    all_lines = raw.splitlines()
    total_lines = len(all_lines)
    if total_lines == 0:
        return f"[ds-context] Log is empty ({source_label})."

    keep = max(50, min(tail_lines, 4000))
    start_idx = max(0, total_lines - keep)
    selected = all_lines[start_idx:]
    numbered = "\n".join(f"{start_idx + i + 1}: {ln}" for i, ln in enumerate(selected))
    if len(numbered) > 130_000:
        numbered = numbered[-130_000:]

    async with DeepSeekClient(default_model=model) as ds:
        res = await ds.complete(
            system=_LOG_SUMMARY_SYSTEM,
            user=(
                f"Source: {source_label} (showing L{start_idx + 1}-L{total_lines} of {total_lines} lines)\n"
                f"Focus: {focus}\n\n"
                f"```text\n{numbered}\n```"
            ),
            model=model,
            reasoning_effort="max",
        )
    elapsed = time.monotonic() - t0
    return f"[ds-context summarize_log | {res.model} | {elapsed:.2f}s | {source_label} ({total_lines} lines)]\n\n{res.content}"


async def review_diff(
    *,
    repo_dir: str | None = None,
    staged_only: bool = False,
    model: str = "deepseek-v4.1-flash",
    cwd: str | Path | None = None,
) -> str:
    """Optional lightweight pre-commit diff review using unlimited DeepSeek V4.1 Flash."""
    import subprocess

    t0 = time.monotonic()
    root = _resolve_root(repo_dir, cwd)
    cmd = ["git", "-C", str(root), "diff"]
    if staged_only:
        cmd.append("--staged")
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=15, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"git diff failed in {root}: {proc.stderr.strip()}")
    diff_text = proc.stdout.strip()
    if not diff_text:
        return f"[ds-context review_diff | {root}] Diff is empty ({'staged' if staged_only else 'working tree'})."

    if len(diff_text) > 140_000:
        diff_text = diff_text[:140_000] + "\n... [diff truncated at 140k chars]"

    async with DeepSeekClient(default_model=model) as ds:
        res = await ds.complete(
            system=_DIFF_REVIEW_SYSTEM,
            user=f"Repository: {root}\nScope: {'staged' if staged_only else 'working tree'}\n\n```diff\n{diff_text}\n```",
            model=model,
            reasoning_effort="max",
        )
    elapsed = time.monotonic() - t0
    return f"[ds-context review_diff | {res.model} | {elapsed:.2f}s | {root}]\n\n{res.content}"
