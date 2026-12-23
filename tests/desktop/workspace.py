"""Keep only reviewable Desktop diagnostics after a run."""

import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

# Shared with tests/support/workspace.ts so either runner can recover interrupted runs.
MARKER = ".loom-test"
DAY = 24 * 60 * 60


def prune(base):
    cutoff = time.time() - DAY
    for path in base.iterdir():
        match = re.fullmatch(r"loom-(?:run-([1-9]\d{0,8})|captures)-[a-zA-Z0-9_]{6,8}", path.name)
        if not match or path.is_symlink() or not path.is_dir():
            continue
        marker = path / MARKER
        try:
            if path.stat().st_uid != os.getuid() or marker.is_symlink() or not marker.is_file():
                continue
            if marker.stat().st_mtime > cutoff:
                continue
            if match[1]:
                try:
                    os.kill(int(match[1]), 0)
                    continue
                except ProcessLookupError:
                    pass
            shutil.rmtree(path)
        except FileNotFoundError:
            pass  # Another worker removed it first.
        except OSError as error:
            print(f"Skipping {path}: {error}", file=sys.stderr)


def seed_browser(profile):
    """Clone the installed Desktop's browser engine, so each profile doesn't download its own 500 MB.

    Without one, or if it's another version, Desktop downloads it as usual.
    """
    folder = "co.anomaly.opencode/browser-engine"
    source = Path.home() / "Library/Application Support" / folder
    target = profile / "state" / folder
    if not source.is_dir() or target.exists():
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    # -c shares the blocks on APFS, so this is instant and takes no space.
    if subprocess.run(["cp", "-cR", source, target], capture_output=True, check=False).returncode:
        shutil.rmtree(target, ignore_errors=True)


def save_captures(out):
    captures = Path(tempfile.mkdtemp(prefix="loom-captures-", dir=out.parent))
    (captures / MARKER).touch()
    print("Captures:", captures, flush=True)
    for path in out.iterdir():
        if path.is_symlink():
            continue
        if path.name in ("server.log", "window.log") and path.is_file():
            path.rename(captures / path.name)
        elif path.is_dir() and (path / "events.json").is_file():
            target = captures / path.name
            target.mkdir()
            for name in ("events.json", "shot.png", "tree.json", "metrics.json", "desktop.log"):
                source = path / name
                if not source.is_symlink() and source.is_file():
                    source.rename(target / name)


@contextmanager
def desktop_workspace(keep_captures=False):
    base = Path(tempfile.gettempdir()).resolve()
    prune(base)
    with tempfile.TemporaryDirectory(prefix=f"loom-run-{os.getpid()}-", dir=base) as root:
        out = Path(root)
        (out / MARKER).touch()
        try:
            yield out
        except BaseException:
            try:
                save_captures(out)
            except OSError as error:
                print(f"Could not save captures: {error}", file=sys.stderr)
            raise
        else:
            if keep_captures:
                save_captures(out)
