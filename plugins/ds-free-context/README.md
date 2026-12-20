# ds-free-context

DeepSeek-powered context reader, parallel file scanner, and incremental project index backed by local `ds-free` (`http://127.0.0.1:4000`).

## Tools

- `ds_read_file`: Extract targeted snippets, line ranges (`locate`), or structured summaries from a single file with exact `Lstart-Lend` citations.
- `ds_scan_files`: Parallel Map-Reduce scan across candidate files (supports explicit `paths`, `glob_pattern`, and `grep_pattern` pre-filtering).
- `ds_index_project`: Build or incrementally update cached File Cards + `repo_map.md` in `~/.cache/ds-free-context/` (tracked by mtime + SHA-256, keeps git status clean).
- `ds_ask_project`: Auto-refresh modified files in the index, pick top relevant files from File Cards, and verify directly against live disk files.

## Entrypoints

- Stdio MCP server: `~/plugins/ds-free-context/bin/ds-context-mcp`
- CLI / Paseo bridge: `~/plugins/ds-free-context/bin/ds-context-cli`
