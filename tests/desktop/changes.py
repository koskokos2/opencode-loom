"""Exercise the packaged page, without injecting test code into the GUI or renderer."""

import json
import sqlite3
import subprocess
from contextlib import closing


def check_live_pr(out, launch, tap, repo, env, revision):
    """Push to the PR while its diff is open, leaving the folder's own branch behind."""
    identity = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"]

    def rev(name):
        return subprocess.check_output(["git", "rev-parse", name], cwd=repo, env=env, text=True).strip()

    def commit(parent, content):
        """A commit the folder's branch doesn't have, without touching its files."""
        blob = subprocess.check_output(
            ["git", "hash-object", "-w", "--stdin"], cwd=repo, env=env, input=content, text=True
        ).strip()
        index = {**env, "GIT_INDEX_FILE": str(out / "pr-index")}
        subprocess.run(["git", "read-tree", parent], cwd=repo, env=index, check=True)
        entry = f"100644,{blob},pushed.ts"
        subprocess.run(["git", "update-index", "--add", "--cacheinfo", entry], cwd=repo, env=index, check=True)
        tree = subprocess.check_output(["git", "write-tree"], cwd=repo, env=index, text=True).strip()
        return subprocess.check_output(
            ["git", *identity, "commit-tree", tree, "-p", parent, "-m", "Push more"], cwd=repo, env=env, text=True
        ).strip()

    first = commit(revision, "export const pushed = 1\n")
    second = commit(first, "export const pushed = 2\n")
    assert rev("HEAD") == revision
    (out / "diff-branch").write_text("feat/tile-cache")

    def push(sha):
        (out / "diff-next-at").unlink(missing_ok=True)
        (out / "diff-next").write_text(sha)

    tab = "side-tab-opencode-worktree-sidebar-"
    push(first)
    launch("pr-live", [tap(tab + "prs", 24), tap(tab + "changes_example_demo_17", 26)], 29)
    assert (out / "diff-head").read_text() == first
    live = (out / "pr-live/tree.json").read_text()
    assert "loom-retry-embed" not in live and "#17 has new commits" in live
    # The tab also checks every 30 seconds while it's on screen. A selection holds the update.
    push(second)
    launch("pr-held", [{"type": "tap", "x": 736, "y": 144, "t": 8}], 45)
    assert (out / "diff-head").read_text() == second
    assert "has new commits" not in (out / "pr-held/tree.json").read_text()
    for name in ["diff-next", "diff-next-at", "diff-branch"]:
        (out / name).unlink()
    assert rev("HEAD") == revision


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

    # The disposable profile asks for a destination. Stop at the chooser,
    # including in Full width, without launching an app or copying a path.
    def chooser(name, events, target):
        rows = launch(name, events, 7)
        assert rows["plugin-prompt-card"]["label"] == "Open in editor"
        elements = json.loads((out / name / "tree.json").read_text())["elements"]
        assert any(e.get("text") == str(target) for e in elements)
        if target.is_file():
            options = {row["label"] for k, row in rows.items() if k and k.startswith("plugin-prompt-opt-")}
            assert not options.intersection({"Terminal", "iTerm2", "Ghostty", "Warp"})

    chooser("open-file", [click(868, 112, 5)], file)
    expand = [tap("loom-full-width-side", 4.5)]
    chooser("open-folder", expand + [click(1075, 71, 5.5)], repo)
    launch("return-side", [tap("loom-collapse", 4.5)], 6)
    expanded = launch("expanded", expand + [click(1012, 71, 5.5)], 7)
    assert "loom-collapse" in expanded and stored("changesPrefs")["layout"] == "split"
    # Chromium can paint the selection before Desktop flushes the saved mode.
    restored = launch("restored", [click(100, 70, 4.5), click(90, 135, 5.2)], 9)
    assert "loom-collapse" in restored and mode()["mode"] == "staged"
    launch("turn", [click(100, 70, 4.5), click(110, 191, 5.3)], 9)
    assert mode()["turn"]
    launch("commits", [click(100, 70, 4.5), click(110, 221, 5.3), click(350, 291, 6)], 10)
    assert (
        mode()["commit"]
        == subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, env=env, text=True).strip()
    )
    launch("count", [tap("loom-collapse", 4), tap("loom-changes-" + str(repo), 5)], 7)
    assert mode()["mode"] == "all" and not mode()["commit"]
    # Allow the embedded diff to finish its initial layout before the wheel event.
    launch("scroll", [{"type": "scroll", "x": 1010, "y": 504, "dy": -550, "t": 6.4, "dur": 0.5}], 9)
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
    thread = [tap("loom-preview-threads", 3), tap("loom-thread-open-thread2", 4)]
    chooser("thread-file", thread, file)
    git("remote", "set-url", "origin", "https://github.com/example/other.git")
    rejected = launch("unrelated-thread", thread, 5.5)
    assert "plugin-prompt-card" not in rejected
    assert "Open a checkout of this repository" in (out / "unrelated-thread/tree.json").read_text()
    git("remote", "set-url", "origin", "https://github.com/example/demo.git")
    chooser("restored-thread", thread, file)
    base = subprocess.check_output(["git", "rev-parse", revision + "~1"], cwd=repo, env=env, text=True).strip()
    (out / "diff-base").write_text(base)
    diff = launch("pr-diff", [tap("loom-preview-threads", 3), tap("loom-thread-diff-thread2", 4)], 10)
    assert "side-tab-opencode-worktree-sidebar-changes_example_demo_17" in diff
    # The session's folder has the PR's repository, so nothing is read from GitHub's diff.
    assert "loom-retry-embed" not in diff and not (out / "pr-diffs").exists()
    assert "loom-diff-source" not in diff
    # A thread also reaches a diff that is already open, expanding the file collapsed here.
    # The page tests assert the position; the capture shows the open file.
    prefix = "side-tab-opencode-worktree-sidebar-"
    again = launch(
        "pr-diff-again",
        [
            tap(prefix + "changes_example_demo_17", 3),
            click(718, 112, 5.5),
            tap(prefix + "prs", 6.5),
            tap("loom-thread-diff-thread2", 8),
        ],
        12,
    )
    assert "loom-retry-embed" not in again and "loom-preview-threads" not in again
    check_live_pr(out, launch, tap, repo, env, revision)
    # The folder can't fetch this revision, so the tab falls back to GitHub's diff.
    (out / "diff-head").write_text("f" * 40)
    fallback = launch("fallback", [], 10)
    assert "loom-retry-embed" not in fallback
    assert (out / "pr-diffs").read_text().splitlines() == ["example/demo#17"]
    local = launch("local-again", [tap("side-tab-opencode-worktree-sidebar-changes", 3)], 8)
    assert "loom-retry-embed" not in local and mode()["mode"] == "all"
    assert before == status()
