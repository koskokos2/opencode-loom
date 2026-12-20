"""Inspect the installed Changes viewer with two synthetic 32 × 32 PNGs."""

import base64
import json
import sqlite3
from contextlib import closing


def check_images(out, env, repo, git, launch, tap, key):
    assert repo.resolve().is_relative_to(out) and env["GIT_ALLOW_PROTOCOL"] == "file"
    env["OPENCODE_BROWSER_LIVE_TEST"] = "1"
    image = repo / "tile.png"
    image.write_bytes(
        base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGO4bKBAU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULADXbjD0Pxs+RAAAAAElFTkSuQmCC"
        )
    )
    git("add", "tile.png")
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "Add red tile")
    image.write_bytes(
        base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGNQcrlMU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAETL5D10dofpAAAAAElFTkSuQmCC"
        )
    )
    assert "plugin-trust-enable" in launch("discover")
    launch(
        "trust",
        [
            tap("plugin-trust-enable", 1.5),
            key(",", 2, cmd=True),
            tap("new-nav-mode-sessions", 2.5),
            key("Escape", 3),
        ],
    )
    opened = launch("image-side", [tap("loom-changes-" + str(repo), 2.5)], 18)
    assert "loom-full-width-side" in opened
    [db] = (out / "isolated-profile").rglob("opencode.sqlite")

    def mode():
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            row = conn.execute(
                "SELECT value FROM state WHERE name=? AND key=?",
                ("plugin.opencode-worktree-sidebar", "changesImage"),
            ).fetchone()
            return json.loads(row[0])["mode"] if row else "side"

    assert mode() == "side"

    def click(x, y, t=5):
        return {"type": "tap", "x": x, "y": y, "t": t}

    launch("image-swipe", [click(950, 392), click(986, 224, 6)], 8)
    assert mode() == "swipe"
    launch("image-onion", [click(1010, 392)], 8)
    assert mode() == "onion"
    launch("image-restored", [], 7)
    assert mode() == "onion"
