"""Exercise the packaged page, without injecting test code into the GUI or renderer."""

import json
import sqlite3
import subprocess
from contextlib import closing


def check_changes(out, env, repo, git, launch, tap, key, session, directories):
    assert repo.resolve().is_relative_to(out)
    git("switch", "-c", "feat/tile-cache")
    file = repo / "cache.ts"
    file.write_text("export const size = 10\n")
    git("add", "cache.ts")
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "Set the cache size")
    assert env["GIT_ALLOW_PROTOCOL"] == "file"
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, env=env, text=True).strip()
    (out / "diff-head").write_text(revision)
    file.write_text("export const size = 12\n")
    (repo / "index.ts").write_text('export { size } from "./cache"\n')
    git("add", "index.ts")
    (repo / "notes.md").write_text("New file for comparison\n" * 90)

    def status():
        return subprocess.check_output(["git", "status", "--porcelain"], cwd=repo, env=env)

    before = status()
    assert "plugin-trust-cap-embeds" in launch("discover")
    launch(
        "trust",
        [
            tap("plugin-trust-enable", 1.5),
            key(",", 2.0, cmd=True),
            tap("new-nav-mode-sessions", 2.6),
            key("Escape", 3.1),
        ],
    )
    [db] = (out / "isolated-profile").rglob("opencode.sqlite")
    assert db.resolve().is_relative_to(out)

    def stored(name):
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            row = conn.execute(
                "SELECT value FROM state WHERE name=? AND key=?", ("plugin.opencode-worktree-sidebar", name)
            ).fetchone()
            assert row, name
            return json.loads(row[0])

    def mode():
        return next(row for row in stored("changesModes")["list"] if row["session"] == session["id"])

    def click(x, y, t):
        return {"type": "tap", "x": x, "y": y, "t": t}

    env["OPENCODE_BROWSER_LIVE_TEST"] = "1"
    side = launch(
        "changes",
        [tap("loom-session-" + session["id"], 2, secondary=True), tap("popup-item-changes", 2.6)],
        18,
    )
    assert "loom-full-width-side" in side and mode()["mode"] == "all"
    expanded = launch("expanded", [tap("loom-full-width-side", 4.5), click(1033, 71, 5.5)], 7)
    assert "loom-collapse" in expanded and stored("changesPrefs")["layout"] == "split"
    restored = launch("restored", [click(100, 70, 4.5), click(90, 135, 5.2)], 7)
    assert "loom-collapse" in restored and mode()["mode"] == "staged"
    launch("turn", [click(100, 70, 4.5), click(110, 191, 5.3)], 7)
    assert mode()["turn"]
    launch("commits", [click(100, 70, 4.5), click(110, 221, 5.3), click(350, 291, 6)], 8)
    assert (
        mode()["commit"]
        == subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, env=env, text=True).strip()
    )
    launch("count", [tap("loom-collapse", 4), tap("loom-changes-" + str(repo), 5)], 7)
    assert mode()["mode"] == "all" and not mode()["commit"]
    launch("scroll", [{"type": "scroll", "x": 1010, "y": 504, "dy": -550, "t": 4.4, "dur": 0.5}], 7)
    assert any(row["top"] > 100 and row.get("path") == "notes.md" for row in stored("changesScroll")["list"])
    other = launch("other-folder", [tap("loom-changes-" + str(directories[2]), 4)], 9)
    assert "side-tab-opencode-worktree-sidebar-changes" in other and "loom-retry-embed" not in other
    assert "loom-session-" + session["id"] in other
    assert before == status()
    (out / "dashboard").touch()
    preview = launch(
        "pr-preview",
        [
            tap("loom-filter-options", 2, secondary=True),
            tap("popup-item-prs", 2.5),
            tap("loom-pr-example/demo#17", 4.6),
        ],
        7,
    )
    assert "loom-preview-files" in preview
    diff = launch("pr-diff", [tap("loom-preview-threads", 3), tap("loom-thread-diff-thread2", 4)], 10)
    assert "side-tab-opencode-worktree-sidebar-changes_example_demo_17" in diff
    assert "loom-retry-embed" not in diff and (out / "pr-diffs").read_text().splitlines() == [
        "example/demo#17"
    ]
    launch("clone", [tap("loom-diff-source", 4), tap("popup-item-clone-0", 5)], 10)
    assert revision[:8] in (out / "clone/tree.json").read_text()
    assert (out / "pr-diffs").read_text().splitlines().count("example/demo#17") == 2
    (out / "diff-head").write_text("f" * 40)
    launch("fallback", [], 10)
    assert "local comparison unavailable" in (out / "fallback/tree.json").read_text()
    assert (out / "pr-diffs").read_text().splitlines().count("example/demo#17") == 3
    local = launch("local-again", [tap("side-tab-opencode-worktree-sidebar-changes", 3)], 8)
    assert "loom-retry-embed" not in local and mode()["mode"] == "all"
    assert before == status()
