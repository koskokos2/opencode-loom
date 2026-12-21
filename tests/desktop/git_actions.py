"""Desktop Git journeys use one disposable checkout and a file-only bare remote."""

import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event

from sidebar import elements, seeded


def check_git(out, run, tap, key, git, env, request, url, repo):
    remote = out / "remote.git"
    peer = out / "peer"
    assert env["GIT_ALLOW_PROTOCOL"] == "file"

    def command(folder, *args):
        return subprocess.check_output(
            ["git", *args], cwd=folder, env=env, stderr=subprocess.PIPE, text=True
        ).strip()

    def commit(folder, filename, text):
        (folder / filename).write_text(text + "\n")
        command(folder, "add", filename)
        command(folder, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", text)

    command(out, "init", "--bare", "-b", "main", str(remote))
    git("remote", "add", "origin", str(remote))
    git("push", "-u", "origin", "main")
    command(out, "clone", str(remote), str(peer))
    session = request("session", {"title": "Inspect checkout", "location": {"directory": str(repo)}})["data"][
        "id"
    ]

    def launch(name, events, at=4.5, **options):
        return run(name, events, live=(url, session), at=at, writes=True, **options)

    def text(name):
        return [e["text"] for e in elements(out, name) if e.get("text")]

    def palette(query):
        return [
            key("e", 1.4, cmd=True, shift=True),
            {"type": "type", "text": query, "t": 1.8, "every": 0.012},
            key("Enter", 2.65),
        ]

    commit(repo, "one.txt", "First change")
    original = command(remote, "rev-parse", "main")
    folder = palette("has:unpushed branch:main")
    check_folder_modifiers(launch, folder, repo, tap)
    check_worktrees(out, repo, launch, folder, palette, tap, key, request, command, text)
    watcher = palette("> git status and setup branch:main")
    setup = launch("watcher", watcher, 5.1)
    assert "loom-watcher-filter" in setup
    assert {"Watcher", "Loom refresh", "Last Git check", "10s", "Current session"} <= set(text("watcher"))
    assert any("Built-in watcher:" in s for s in text("watcher"))
    assert "Untracked-file cache" not in text("watcher")
    launch("optimizations", watcher + [tap("loom-git-optimizations", 4.2)], 5.5)
    assert "git config --local core.untrackedCache true" in text("optimizations")
    editor = launch("open-in", folder + [tap("popup-item-open-in", 3.3)])
    assert str(repo) in text("open-in") and "loom-popup-filter" not in editor
    assert "Copy path" in text("open-in"), text("open-in")[-13:]
    push = [tap("loom-push-" + str(repo), 1.85)]
    launch("confirm-push", push)
    assert "Push main?" in text("confirm-push"), text("confirm-push")[-10:]
    assert command(remote, "rev-parse", "main") == original
    # The first hook output should be visible while the child is still running.
    hook = repo / ".git/hooks/pre-push"
    hook.write_text("#!/bin/sh\necho 'Checking local push' >&2\nsleep 3\nexit 1\n")
    hook.chmod(0o700)
    streaming = launch("streaming", push + [key("Enter", 2.9)], 4.3)
    assert "Running" in streaming["loom-git-status"]["text"]
    assert "Checking local push" in text("streaming"), text("streaming")[-10:]
    hook.unlink()
    assert command(remote, "rev-parse", "main") == original
    cancelled = launch("cancel-push", push + [key("Escape", 2.6)])
    assert "loom-git-status" not in cancelled
    assert command(remote, "rev-parse", "main") == original
    offline = out / "unavailable.git"
    remote.rename(offline)
    try:
        failed = launch("offline-push", push + [key("Enter", 2.9)], 5)
        assert "Failed" in failed["loom-git-status"]["text"]
        assert "loom-push-" + str(repo) in failed
        assert command(offline, "rev-parse", "main") == original
    finally:
        offline.rename(remote)
    sent = launch("push", push + [key("Enter", 2.9), key("Enter", 2.96)])
    assert sent["loom-git-status"]["text"] == "Push main · Completed"
    assert command(remote, "rev-parse", "main") == command(repo, "rev-parse", "main")
    assert "loom-push-" + str(repo) not in sent
    # Drop only the acknowledgement, after Git has updated the remote.
    # Even a second Enter must not replay an operation with an unknown result.
    commit(repo, "ack.txt", "Lost acknowledgement")
    expected = command(repo, "rev-parse", "HEAD")
    plugin = seeded(out, Path(__file__).resolve().parents[2] / "gui", "lost-push", {})
    actions = plugin / "git-actions.js"
    source = actions.read_text()
    call = "run.done = await execute(data.rpc, plan, run.runID)"
    assert source.count(call) == 1
    actions.write_text(
        source.replace(call, 'await execute(data.rpc, plan, run.runID)\nthrow Error("lost reply")')
    )
    hook.write_text("#!/bin/sh\necho push >> .git/push-attempts\n")
    hook.chmod(0o700)
    try:
        lost = launch("lost-push", push + [key("Enter", 2.9), key("Enter", 2.96)], 5.5, plugin=plugin)
        assert "Result unknown" in lost["loom-git-status"]["text"]
        assert "loom-git-dismiss" in lost and "loom-git-fix" not in lost
        assert "Check the checkout before retrying" in "\n".join(text("lost-push"))
        assert "loom-push-" + str(repo) not in lost
        assert (repo / ".git/push-attempts").read_text().splitlines() == ["push"]
        assert command(remote, "rev-parse", "main") == expected == command(repo, "rev-parse", "HEAD")
        commit(repo, "dismiss.txt", "Check dismissal")
        dismissed = launch(
            "dismiss-unknown",
            push + [key("Enter", 2.9), tap("loom-git-dismiss", 4.6), key("i", 5.3, cmd=True, alt=True)],
            6.5,
            plugin=plugin,
        )
        assert (
            "loom-choice-filter" in dismissed
            and "loom-choice-failure:" + str(repo) + ":push" not in dismissed
        )
        assert (repo / ".git/push-attempts").read_text().splitlines() == ["push", "push"]
        assert command(remote, "rev-parse", "main") == command(repo, "rev-parse", "HEAD")
    finally:
        hook.unlink()
    # Leave Desktop in the same session with no plugin events or focus change.
    # The second poll must notice Git writes made outside Loom.
    commit(repo, "external.txt", "External commit")

    def external():
        Event().wait(13)
        git("push")
        (repo / "external.txt").write_text("Edited outside Loom\n")

    with ThreadPoolExecutor(1) as pool:
        change = pool.submit(external)
        refreshed = launch("external-push", [], 23)
        change.result()
    assert command(remote, "rev-parse", "main") == command(repo, "rev-parse", "HEAD")
    assert "loom-push-" + str(repo) not in refreshed
    assert refreshed["loom-changes-" + str(repo)]["label"] == "Changes · 1"
    git("restore", "external.txt")
    command(peer, "pull", "--ff-only")
    commit(peer, "two.txt", "Incoming")
    command(peer, "push")
    git("fetch")
    pull = [tap("loom-pull-" + str(repo), 1.95)]
    received = launch("pull", pull)
    assert received["loom-git-status"]["text"] == "Pull main · Completed"
    assert (repo / "two.txt").read_text() == "Incoming\n"
    assert "loom-pull-" + str(repo) not in received
    git("branch", "topic")
    launch("choose-branch", palette("> switch branch:main"))
    assert "Switch branch" in text("choose-branch"), [s for s in text("choose-branch") if s][-10:]
    switch = palette("> switch branch:main") + [
        {"type": "type", "text": "topic", "t": 3.4},
        key("Enter", 4.1),
    ]
    switched = launch("switch", switch, 6.3)
    assert command(repo, "branch", "--show-current") == "topic", text("switch")[-12:]
    assert "Completed" in switched["loom-git-status"]["text"]
    commit(peer, "three.txt", "Update base")
    command(peer, "push")
    git("fetch")
    for alt in (False, True):
        menu = launch(
            "topic-alt" if alt else "topic-menu",
            [
                {"t": 2.3, "hold": "alt" if alt else ""},
                tap("loom-dir-" + str(repo), 2.7, secondary=True),
                {"t": 3.2, "hold": ""},
            ],
        )
        action = "rebase" if alt else "merge"
        assert menu["popup-item-" + action]["label"] == ("Rebase main" if alt else "Merge main")
        assert (
            menu["popup-item-push"]["rect"][1]
            < menu["popup-item-" + action]["rect"][1]
            < menu["popup-item-switch"]["rect"][1]
        )
    merge = palette("> merge branch:topic")
    merged = launch("merge", merge, 5.2)
    assert "Completed" in merged["loom-git-status"]["text"]
    assert (repo / "three.txt").read_text() == "Update base\n"
    commit(repo, "extra.txt", "Local commit")
    commit(peer, "four.txt", "Updated again")
    command(peer, "push")
    git("fetch")
    rebase = palette("> rebase branch:topic") + [key("Enter", 3.55)]
    rebased = launch("rebase", rebase, 5.4)
    assert "Completed" in rebased["loom-git-status"]["text"], text("rebase")[-10:]
    assert command(repo, "rev-parse", "HEAD^") == command(remote, "rev-parse", "main")
    assert (repo / "extra.txt").read_text() == "Local commit\n"
    git("switch", "main")
    (repo / "two.txt").write_text("local\n")
    commit(peer, "two.txt", "Incoming again")
    command(peer, "push")
    git("fetch")
    failed = launch("blocked", pull)
    assert "loom-git-stash" in failed and "Failed" in failed["loom-git-status"]["text"]
    assert (repo / "two.txt").read_text() == "local\n"
    inbox = launch(
        "failure-inbox", pull + [tap("loom-git-close", 4.3), key("i", 5.1, cmd=True, alt=True)], 6.2
    )
    assert "loom-choice-failure:" + str(repo) + ":pull" in inbox
    reopened = launch(
        "failure-output",
        pull + [tap("loom-git-close", 4.3), key("i", 5.1, cmd=True, alt=True), key("Enter", 5.9)],
        7,
    )
    assert "loom-git-stash" in reopened
    assert "Failed" in reopened["loom-git-status"]["text"]
    retry = pull + [tap("loom-git-stash", 4.3), key("Enter", 5.25)]
    conflict = launch("reapply", retry, 7.3)
    assert "loom-git-backup" in conflict and "loom-git-stash" not in conflict
    assert "Failed" in conflict["loom-git-status"]["text"]
    assert command(repo, "rev-parse", "HEAD") == command(remote, "rev-parse", "main")
    assert command(repo, "show", "stash:two.txt") == "local"
    assert "UU two.txt" in command(repo, "status", "--porcelain")


def check_folder_modifiers(launch, folder, repo, tap):
    modifier = "alt" if sys.platform == "darwin" else "shift"
    for held in ("", modifier):
        menu = launch(
            "folder-modifier-" + (held or "plain"),
            folder[:-1]
            + [
                {"t": 2.55, "hold": held},
                {**tap("loom-popup-folder-" + str(repo), 2.95), "type": "secondary-click"},
                {"t": 3.5, "hold": ""},
            ],
        )

        # A branch tracking origin/main shows incoming commits under Pull.
        assert "popup-item-merge" not in menu and "popup-item-rebase" not in menu
        for a, b in [("copy-pr", "review"), ("discard", "changes"), ("copy", "reveal")]:
            assert ("popup-item-" + a in menu) == bool(held)
            assert ("popup-item-" + b in menu) != bool(held)


def check_worktrees(out, repo, launch, folder, palette, tap, key, request, command, text):
    def paths():
        return {
            line.removeprefix("worktree ")
            for line in command(repo, "worktree", "list", "--porcelain").splitlines()
            if line.startswith("worktree ")
        }

    before = paths()
    main = launch("main-menu", folder)
    assert "popup-item-worktree-remove" not in main
    assert "popup-item-worktree-create" not in main and "popup-item-watcher" not in main
    launch("worktree-create", palette("> new worktree branch:main") + [key("Enter", 4.1)], 6.3)
    added = paths() - before
    assert len(added) == 1, text("worktree-create")[-10:]
    path = next(iter(added))
    assert path.startswith(str(out) + "/")
    assert command(path, "rev-parse", "HEAD") == command(repo, "rev-parse", "HEAD")
    assert not command(path, "branch", "--show-current")
    branch = "linked-checkout"
    command(path, "switch", "-c", branch)
    created = request("session", {"title": "Created worktree", "location": {"directory": path}})["data"]
    remove = palette("branch:" + branch)[:-1] + [
        tap("loom-popup-folder-" + path, 2.95),
        tap("popup-item-worktree-remove", 3.6),
    ]
    launch("worktree-confirm", remove, 5)
    assert "Delete linked worktree?" in text("worktree-confirm"), text("worktree-confirm")[-10:]
    assert paths() == before | added
    launch("worktree-remove", remove + [key("Enter", 4.4)], 6.4)
    assert paths() == before, text("worktree-remove")[-10:]
    assert request("session/" + created["id"])["data"]["time"]["archived"]
    assert command(repo, "branch", "--list", branch)
    dirty = palette("has:changes branch:refunds") + [
        tap("popup-item-worktree-remove", 3.45),
        key("Enter", 4.5),
    ]
    launch("dirty-confirm", dirty, 5.9)
    assert "Discard local changes and delete this worktree?" in text("dirty-confirm"), text("dirty-confirm")[
        -10:
    ]
    assert paths() == before and (out / "refunds/source.ts").exists()
