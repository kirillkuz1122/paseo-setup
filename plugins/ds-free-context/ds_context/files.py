"""Deterministic file discovery, line numbering, and safe text reading."""

from __future__ import annotations

import fnmatch
import hashlib
import os
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path

IGNORED_DIRS = frozenset({
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    "dist",
    "build",
    "target",
    ".next",
    ".nuxt",
    ".cache",
    "coverage",
    ".turbo",
    ".artel",
})

IGNORED_EXTENSIONS = frozenset({
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".svg", ".pdf",
    ".zip", ".tar", ".gz", ".bz2", ".xz", ".7z",
    ".woff", ".woff2", ".ttf", ".eot", ".otf",
    ".mp3", ".wav", ".ogg", ".mp4", ".webm", ".mov",
    ".pyc", ".pyo", ".so", ".dylib", ".dll", ".exe", ".bin",
    ".sqlite", ".sqlite3", ".db", ".db-wal", ".db-shm",
    ".lock",
})

IGNORED_FILENAMES = frozenset({
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "bun.lockb",
    "Cargo.lock",
    "poetry.lock",
    "uv.lock",
})

# Секреты в индекс и обзоры не берём: текст файлов уходит модели.
SECRET_EXTENSIONS = frozenset({".key", ".pem", ".p12", ".pfx", ".jks", ".keystore", ".kdbx", ".ppk"})
SECRET_FILENAMES = frozenset({
    ".netrc", ".npmrc", ".pypirc", ".pgpass", ".htpasswd", "credentials", "credentials.json",
    "secrets.json", "secrets.yaml", "secrets.yml", "secrets.toml", "auth.json", "token.json",
    "id_rsa", "id_ed25519", "id_ecdsa", "id_dsa",
})


def is_secret_name(name: str) -> bool:
    """True for files that usually hold passwords, tokens or private keys."""
    low = name.lower()
    if low.endswith((".example", ".sample", ".template")):
        return False
    return (
        low == ".env" or low.startswith(".env.") or low.endswith(".env")
        or low in SECRET_FILENAMES or Path(low).suffix in SECRET_EXTENSIONS
    )


MAX_INDEXABLE_FILE_BYTES = 512 * 1024  # 512 KB per file for project indexing
MAX_SINGLE_READ_BYTES = 4 * 1024 * 1024  # 4 MB cap for single-file extraction


@dataclass(frozen=True)
class FileSlice:
    """Line-numbered slice of a text file."""

    path: Path
    content: str
    numbered_content: str
    total_lines: int
    start_line: int
    end_line: int
    size_bytes: int


def resolve_path(target: str | Path, cwd: str | Path | None = None) -> Path:
    """Resolve absolute or cwd-relative path without failing on missing targets."""
    p = Path(target).expanduser()
    if p.is_absolute():
        return p.resolve()
    base = Path(cwd).expanduser().resolve() if cwd else Path.cwd().resolve()
    return (base / p).resolve()


def find_git_root(start: Path) -> Path | None:
    """Return the enclosing git top-level directory if inside a git repository."""
    try:
        proc = subprocess.run(
            ["git", "-C", str(start), "rev-parse", "--show-toplevel"],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return Path(proc.stdout.strip()).resolve()
    except Exception:
        pass
    return None


def _is_binary_bytes(sample: bytes) -> bool:
    return b"\x00" in sample


def is_ignored_path(rel_path: str, file_path: Path) -> bool:
    """Skip binaries, lockfiles, caches, and build directories."""
    parts = Path(rel_path).parts
    if any(part in IGNORED_DIRS for part in parts[:-1]):
        return True
    name = file_path.name
    if name in IGNORED_FILENAMES or is_secret_name(name):
        return True
    if file_path.suffix.lower() in IGNORED_EXTENSIONS:
        return True
    if name.endswith(".min.js") or name.endswith(".min.css"):
        return True
    return False


def number_lines(lines: list[str], start_line: int = 1) -> str:
    """Prefix every line with its 1-based line number so the model cites accurately."""
    return "\n".join(f"{start_line + idx}: {line}" for idx, line in enumerate(lines))


def read_text_file(
    path: Path,
    *,
    start_line: int | None = None,
    end_line: int | None = None,
    max_bytes: int = MAX_SINGLE_READ_BYTES,
) -> FileSlice:
    """Read a text file (or line range) safely and produce line-numbered text."""
    if not path.exists():
        raise FileNotFoundError(f"File not found: {path}")
    if not path.is_file():
        raise IsADirectoryError(f"Not a regular file: {path}")

    size_bytes = path.stat().st_size
    if size_bytes > max_bytes and start_line is None and end_line is None:
        raise ValueError(
            f"File is {size_bytes:,} bytes (limit {max_bytes:,}); pass start_line/end_line to slice it."
        )

    with path.open("rb") as fh:
        sample = fh.read(8192)
        if _is_binary_bytes(sample):
            raise ValueError(f"Binary file cannot be analyzed as text: {path}")

    raw_text = path.read_text(encoding="utf-8", errors="replace")
    all_lines = raw_text.splitlines()
    total_lines = len(all_lines)

    s = max(1, start_line or 1)
    e = min(total_lines, end_line or total_lines) if total_lines > 0 else 0
    selected = all_lines[s - 1 : e] if e >= s else []
    content = "\n".join(selected)
    numbered = number_lines(selected, s)
    return FileSlice(
        path=path,
        content=content,
        numbered_content=numbered,
        total_lines=total_lines,
        start_line=s if selected else 1,
        end_line=e if selected else 0,
        size_bytes=size_bytes,
    )


def chunk_lines(
    lines: list[str],
    *,
    start_line: int = 1,
    max_chars: int = 110_000,
    overlap_lines: int = 25,
) -> list[tuple[int, int, str]]:
    """Split lines into overlapping line-numbered chunks bounded by character size."""
    if not lines:
        return [(start_line, start_line - 1, "")]

    chunks: list[tuple[int, int, str]] = []
    idx = 0
    total = len(lines)
    while idx < total:
        char_count = 0
        end_idx = idx
        while end_idx < total:
            line_len = len(lines[end_idx]) + 10
            if end_idx > idx and char_count + line_len > max_chars:
                break
            char_count += line_len
            end_idx += 1

        chunk_start = start_line + idx
        chunk_end = start_line + end_idx - 1
        numbered = number_lines(lines[idx:end_idx], chunk_start)
        chunks.append((chunk_start, chunk_end, numbered))

        if end_idx >= total:
            break
        next_idx = max(idx + 1, end_idx - overlap_lines)
        idx = next_idx

    return chunks


def _git_list_files(root: Path) -> list[Path] | None:
    try:
        proc = subprocess.run(
            ["git", "-C", str(root), "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
            capture_output=True,
            timeout=8,
            check=False,
        )
        if proc.returncode != 0:
            return None
        items = [item for item in proc.stdout.split(b"\x00") if item]
        paths: list[Path] = []
        for raw in items:
            rel = raw.decode("utf-8", errors="replace")
            full = root / rel
            if full.is_file() and not is_ignored_path(rel, full):
                paths.append(full)
        return paths
    except Exception:
        return None


def _walk_files(root: Path) -> list[Path]:
    collected: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in IGNORED_DIRS and not d.startswith(".git"))
        for fname in sorted(filenames):
            full = Path(dirpath) / fname
            rel = os.path.relpath(full, root)
            if full.is_file() and not is_ignored_path(rel, full):
                collected.append(full)
    return collected


def list_project_files(
    root: Path,
    *,
    max_file_bytes: int = MAX_INDEXABLE_FILE_BYTES,
) -> list[Path]:
    """List text-candidate files in a project, respecting .gitignore when available."""
    raw_files = _git_list_files(root)
    if raw_files is None:
        raw_files = _walk_files(root)

    result: list[Path] = []
    for f in raw_files:
        try:
            st = f.stat()
            if st.st_size <= 0 or st.st_size > max_file_bytes:
                continue
            with f.open("rb") as fh:
                if _is_binary_bytes(fh.read(2048)):
                    continue
            result.append(f)
        except OSError:
            continue
    return sorted(result)


def discover_target_files(
    *,
    root_dir: Path,
    paths: list[str] | None = None,
    glob_pattern: str | None = None,
    grep_pattern: str | None = None,
    max_files: int = 25,
    cwd: Path | None = None,
) -> list[Path]:
    """Resolve files from explicit paths, glob, and optional regex pre-filter."""
    candidates: list[Path] = []
    seen: set[Path] = set()

    if paths:
        for raw in paths:
            resolved = resolve_path(raw, cwd or root_dir)
            if resolved.is_file():
                if resolved not in seen:
                    seen.add(resolved)
                    candidates.append(resolved)
            elif resolved.is_dir():
                for f in list_project_files(resolved):
                    if f not in seen:
                        seen.add(f)
                        candidates.append(f)
    else:
        candidates = list_project_files(root_dir)

    if glob_pattern:
        filtered: list[Path] = []
        for f in candidates:
            try:
                rel = os.path.relpath(f, root_dir)
            except ValueError:
                rel = str(f)
            if fnmatch.fnmatch(rel, glob_pattern) or fnmatch.fnmatch(f.name, glob_pattern):
                filtered.append(f)
        candidates = filtered

    if grep_pattern:
        regex = re.compile(grep_pattern, re.IGNORECASE)
        scored: list[tuple[int, Path]] = []
        for f in candidates:
            try:
                text = f.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            hits = len(regex.findall(text))
            if hits > 0:
                scored.append((hits, f))
        scored.sort(key=lambda item: (-item[0], str(item[1])))
        candidates = [f for _, f in scored]

    return candidates[: max(1, max_files)]


def file_sha256(path: Path) -> str:
    """Compute SHA-256 hex digest of a file."""
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for block in iter(lambda: fh.read(65536), b""):
            h.update(block)
    return h.hexdigest()
