"""Unit tests for ds_context file utilities, chunking, batching, and JSON parsing."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from ds_context.client import extract_json_payload
from ds_context.engine import _pack_file_batches
from ds_context.files import chunk_lines, discover_target_files, list_project_files, number_lines, read_text_file


class DsContextUnitTests(unittest.TestCase):
    def test_secret_files_never_listed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            hidden = [".env", ".env.local", "prod.env", "sidecar.key", "tls.pem", "credentials.json", "id_rsa", "auth.json"]
            for name in [*hidden, ".env.example", "main.py", "keyboard.py"]:
                (root / name).write_text("x = 1\n", encoding="utf-8")
            names = {rel if isinstance(rel, str) else Path(getattr(rel, "path", rel)).name for rel in list_project_files(root)}
            names = {Path(n).name for n in names}
            self.assertFalse(names & set(hidden), names)
            self.assertLessEqual({".env.example", "main.py", "keyboard.py"}, names)

    def test_number_lines_and_read_slice(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "sample.py"
            p.write_text("alpha\nbeta\ngamma\ndelta\n", encoding="utf-8")
            sl = read_text_file(p, start_line=2, end_line=3)
            self.assertEqual(sl.total_lines, 4)
            self.assertEqual(sl.start_line, 2)
            self.assertEqual(sl.end_line, 3)
            self.assertEqual(sl.numbered_content, "2: beta\n3: gamma")

    def test_chunk_lines_overlap(self) -> None:
        lines = [f"line_{i}_" + ("x" * 30) for i in range(1, 51)]
        chunks = chunk_lines(lines, start_line=1, max_chars=500, overlap_lines=3)
        self.assertGreater(len(chunks), 2)
        self.assertEqual(chunks[0][0], 1)
        self.assertEqual(chunks[-1][1], 50)
        # Second chunk must overlap with end of first chunk
        self.assertLessEqual(chunks[1][0], chunks[0][1])

    def test_discover_files_filters_ignored_and_grep(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "src").mkdir()
            (root / "node_modules").mkdir()
            (root / "src" / "auth.py").write_text("def verify_token(): pass\n", encoding="utf-8")
            (root / "src" / "math.py").write_text("def add(a, b): return a + b\n", encoding="utf-8")
            (root / "node_modules" / "dep.js").write_text("verify_token()\n", encoding="utf-8")
            (root / "bin.dat").write_bytes(b"\x00\x01\x02verify_token")

            found = discover_target_files(root_dir=root, grep_pattern=r"verify_token")
            self.assertEqual(found, [(root / "src" / "auth.py").resolve()])

    def test_extract_json_payload_handles_fences(self) -> None:
        raw = "Here you go:\n```json\n{\"files\": [{\"path\": \"a.py\"}]}\n```"
        parsed = extract_json_payload(raw)
        self.assertEqual(parsed["files"][0]["path"], "a.py")

    def test_pack_file_batches_respects_limits(self) -> None:
        entries = [(f"f{i}.py", "x" * 100) for i in range(5)]
        batches = _pack_file_batches(entries, max_batch_chars=350, max_files_per_batch=2)
        self.assertEqual(len(batches), 3)
        self.assertEqual([len(b) for b in batches], [2, 2, 1])

        char_batches = _pack_file_batches(entries, max_batch_chars=200, max_files_per_batch=10)
        self.assertEqual(len(char_batches), 5)

    def test_number_lines_offset(self) -> None:
        self.assertEqual(number_lines(["a", "b"], start_line=10), "10: a\n11: b")


if __name__ == "__main__":
    unittest.main()
