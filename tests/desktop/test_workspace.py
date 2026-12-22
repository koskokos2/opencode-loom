import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from workspace import MARKER, desktop_workspace, prune


class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.base = Path(directory.name).resolve()
        override = patch.object(tempfile, "tempdir", str(self.base))
        override.start()
        self.addCleanup(override.stop)

    def test_success(self):
        with desktop_workspace() as out:
            (out / "server.log").touch()
        self.assertEqual(list(self.base.iterdir()), [])

    def test_failure_retains_diagnostics_only(self):
        with self.assertRaisesRegex(RuntimeError, "failed"):
            with desktop_workspace() as out:
                case = out / "login"
                case.mkdir()
                for name in ("events.json", "shot.png", "tree.json", "metrics.json", "desktop.log"):
                    (case / name).touch()
                (case / "rune").mkdir()
                (out / "isolated-profile").mkdir()
                (out / "server.log").touch()
                raise RuntimeError("failed")
        captures, = self.base.iterdir()
        self.assertEqual({p.name for p in captures.iterdir()}, {MARKER, "server.log", "login"})
        self.assertEqual(
            {p.name for p in (captures / "login").iterdir()},
            {"events.json", "shot.png", "tree.json", "metrics.json", "desktop.log"},
        )

    def test_expiry_skips_live_runs_and_unowned_paths(self):
        with desktop_workspace(keep_captures=True) as out:
            (out / "server.log").touch()
        captures, = self.base.iterdir()
        with desktop_workspace() as live:
            self.assertTrue((captures / "server.log").exists())
            other = self.base / "unrelated"
            other.mkdir()
            link = self.base / "loom-captures-abcd1234"
            link.symlink_to(other)
            unmarked = self.base / "loom-run-1234-abcd12"
            unmarked.mkdir()
            for path in (live, captures, other):
                (path / MARKER).touch()
                os.utime(path / MARKER, (1, 1))
            prune(self.base)
            self.assertFalse(captures.exists())
            for path in (live, link, other, unmarked):
                self.assertTrue(path.exists())
