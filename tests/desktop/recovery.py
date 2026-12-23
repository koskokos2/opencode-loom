"""Check the live UI against staged, unstaged and untracked Git state."""

import subprocess

from sidebar import elements, seeded


def check_recovery(out, run, tap, key, git, env, request, url, repo, gui):
    assert repo.is_relative_to(out) and env["GIT_ALLOW_PROTOCOL"] == "file"

    def read(*args, folder=repo):
        return subprocess.check_output(["git", *args], env=env, cwd=folder, text=True).strip()

    def texts(name):
        return [e["text"] for e in elements(out, name) if e.get("text")]

    def command(query):
        return [
            key("e", 1.1, cmd=True, shift=True),
            {"type": "type", "text": "> " + query + " branch:main", "t": 1.55, "every": 0.015},
            key("Enter", 2.5),
        ]

    session = request("session", {"title": "Backup test", "location": {"directory": str(repo)}})["data"]

    def launch(name, events, at=5, **kwargs):
        return run(name, events, live=(url, session["id"]), at=at, writes=True, **kwargs)

    target = repo / "tracked.txt"
    target.write_text("initial\n")
    git("add", "tracked.txt")
    git("commit", "-m", "Create inventory")
    target.write_text("staged\n")
    git("add", "tracked.txt")
    target.write_text("unstaged\n")
    other = repo / "new.txt"
    other.write_text("untracked\n")
    expected = read("status", "--porcelain")
    discard = command("discard") + [key("Enter", 3.4)]
    preview = launch("discard", discard + [tap("toast-action-0", 4.6)], 6.2, until="Untracked")
    assert all("loom-backup-" + kind in preview for kind in ["staged", "unstaged", "untracked"])
    assert not read("status", "--porcelain")
    assert target.read_text() == "initial\n" and not other.exists()
    sha = read("rev-parse", "stash")
    activity = command("git activity")
    log = launch("timeline", activity)
    assert "loom-log-search" in log and "Backups · 1" in texts("timeline")
    assert any("Create inventory" in t for t in texts("timeline"))
    match = launch("reflog", activity + [{"type": "type", "text": "inventory", "t": 3.7}])
    assert "loom-log-entry-0" in match and "loom-log-entry-1" not in match
    inspect = activity + [tap("loom-log-1", 3.5), tap("loom-log-backup-0", 4.1)]
    patch = launch("patch", inspect + [tap("loom-backup-unstaged", 4.85)], 6)
    assert "loom-backup-patch" in patch
    assert "+unstaged" in texts("patch") and "-staged" in texts("patch")
    restore = inspect + [tap("loom-backup-restore", 5.15)]
    launch("restore", restore, 7.7)

    def verify(folder):
        assert read("status", "--porcelain", folder=folder) == expected
        assert read("show", ":tracked.txt", folder=folder) == "staged"
        assert (folder / "tracked.txt").read_bytes() == b"unstaged\n"
        assert (folder / "new.txt").read_bytes() == b"untracked\n"

    verify(repo)
    assert read("rev-parse", "stash") == sha
    assert "Restore in new worktree" in launch("blocked", inspect, 5.4)["loom-backup-restore"]["label"]
    launch("separate", restore, 8)
    [separate] = out.glob("loom-recovery-*")
    verify(separate)
    verify(repo)
    assert read("rev-parse", "stash") == sha and not read("branch", "--show-current", folder=separate)
    git("stash", "drop", "stash@{0}")
    missing = launch("missing", activity + [tap("loom-log-1", 3.55)])
    assert "loom-log-backup-0" not in missing and any("no longer available" in t for t in texts("missing"))
    await_health = command("maintenance")
    await_health[1]["text"] = "> maintenance"
    low = seeded(out, gui, "health", {"maintenance": {"enabled": True, "branches": 1, "stashes": 50}})
    mute = "loom-mute-" + str(repo / ".git")
    rows = launch("maintenance", await_health, plugin=low)
    assert rows[mute]["label"] == "Mute"
    muted = await_health + [tap(mute, 3.65)]
    assert launch("muted", muted, plugin=low)[mute]["label"] == "Unmute"
    assert launch("unmuted", muted + [tap(mute, 4.25)], plugin=low)[mute]["label"] == "Mute"
    draft = launch("cleanup", await_health + [tap("loom-clean-" + str(repo / ".git"), 3.8)], plugin=low)
    assert "Local branches:" in draft["prompt"]["text"]
    assert not request("session/" + session["id"] + "/message")["data"]
    # With no origin configured this is a real, local-only failure.
    failure = command("push")
    failed = launch("failure", failure)
    assert "loom-git-status" not in failed and "Push main failed" in texts("failure")
    prompt = launch("fix", failure + [tap("toast-action-0", 4.5)], 6)["prompt"]["text"]
    assert "Push main" in prompt and "Output:" in prompt and "Branch main" in prompt
    assert "No configured push destination" in prompt
    recent = launch("failed-only", activity + [tap("loom-log-2", 3.5), tap("loom-log-entry-0", 4.1)])
    assert "loom-log-fix" in recent and "No configured push destination" not in "\n".join(
        texts("failed-only")
    )
    # A stale snapshot or a busy index must never turn a failed discard into a success.
    lock = repo / ".git/index.lock"
    lock.touch(exist_ok=False)
    try:
        locked = launch("locked", discard)
        assert "loom-git-status" not in locked and "Discard changes failed" in texts("locked")
    finally:
        lock.unlink()
    verify(repo)
    # Inject the same change between the two native reads every run. A changed
    # checkout cancels the request before it reaches the mutation endpoint.
    delayed = seeded(out, gui, "stale", {})
    actions = delayed / "git-actions.js"
    source = actions.read_text()
    assert "const fresh = await state(directory)" in source
    actions.write_text(
        source.replace(
            "const fresh = await state(directory)",
            'const fresh = { ...await state(directory), branch: "different" }',
        )
    )
    stale = launch("stale", discard, plugin=delayed)
    assert "loom-git-status" not in stale and any(
        "checkout or agent activity changed" in s for s in texts("stale")
    )
    verify(repo)
