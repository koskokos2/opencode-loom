"""Inbox grouping, attention shortcuts, snoozing and restoring in Desktop."""

from groups import plain_menu
from sidebar import elements, seeded


def check_inbox(out, run, tap, key):
    start = [key("i", 0.45, cmd=True, alt=True)]
    rows = run("inbox", start)
    assert rows["loom-popup-active"]["label"] == "Inbox · 6"
    assert "loom-choice-filter" in rows and "loom-choice-list" in rows
    labels = [e.get("text", "") for e in elements(out, "inbox")]
    assert "Needs you · 6" in labels and "Running · 2" in labels
    choices = [(k, v["label"]) for k, v in rows.items() if k and k.startswith("loom-choice-ses_")]
    first, title = choices[0]
    context = run("inbox-actions", start + [tap(first, 1, secondary=True)])
    assert "popup-item-read" in context and "popup-item-actions" not in context
    labels = plain_menu(out, "inbox-actions")
    assert labels[:2] == ["Until tomorrow", "Until the next update"]
    assert labels[2] in ("Mark as read", "Mark as unread")
    assert labels[3:] == ["Changes", "Pin", "Pin globally"]
    assert rows["loom-inbox-all"]["rect"][3] == 22
    next_item = key("n", 0.45, cmd=True, alt=True)
    assert run("inbox-next", [next_item])["title-button"]["label"] == title
    assert (
        run("inbox-cycle", [next_item, key("n", 1.45, cmd=True, alt=True)])["title-button"]["label"]
        == choices[1][1]
    )
    keyboard = start + [key("Enter", 1, shift=True), tap("popup-item-update", 1.55)]
    snoozed = run("inbox-snooze", keyboard)
    assert first not in snoozed and snoozed["loom-popup-active"]["label"] == "Inbox · 5"
    assert "loom-session-" + first.removeprefix("loom-choice-") in snoozed
    show = keyboard + [tap("loom-inbox-snoozed", 2)]
    sleeping = run("inbox-sleeping", show)
    later = first.replace("loom-choice-", "loom-later-")
    assert first in sleeping and sleeping[later]["label"] == "Restore"
    restore_menu = run("inbox-restore-menu", show + [tap(first, 2.45, secondary=True)])
    assert "popup-item-restore" in restore_menu and "popup-item-tomorrow" not in restore_menu
    restored = run("inbox-restore", show + [tap(later, 2.45), tap("loom-inbox-all", 2.85)])
    assert first in restored and restored["loom-popup-active"]["label"] == "Inbox · 6"
    tomorrow = run("inbox-tomorrow", start + [tap(later, 1), tap("popup-item-tomorrow", 1.55)])
    assert first not in tomorrow and tomorrow["loom-popup-active"]["label"] == "Inbox · 5"
    search = start + [{"type": "type", "t": 1, "text": "tile cache"}]
    match = run("inbox-filter", search)
    assert first in match and "loom-later-" + choices[1][0].removeprefix("loom-choice-") not in match
    assert match["loom-popup-active"]["label"] == "Inbox · 6"


def live_inbox(out, run, tap, key, git, request, url, directories, gui):
    repo, other = directories[:2]

    def session(name, path):
        return request("session", {"title": name, "location": {"directory": str(path)}})["data"]["id"]

    active = session("Checkout session", repo)
    target = session("Refund session", other)

    def launch(name, events, **kwargs):
        return run(name, events, live=(url, active), **kwargs)

    def texts(name):
        return [e.get("text", "") for e in elements(out, name)]

    start = [key("i", 1.45, cmd=True, alt=True)]
    since = start + [tap("loom-inbox-since", 2.4)]
    first = launch("first", since)
    assert "loom-since-save" in first and "loom-since-resume" in first
    assert "Save a starting point to compare against next time." in texts("first")
    manual = launch("save", since + [tap("loom-since-save", 3.1)])
    assert "loom-since" not in manual

    def commit(text, amend=False):
        (repo / "tracked.txt").write_text(text + "\n")
        git("add", "tracked.txt")
        git(
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            *(["--amend"] if amend else []),
            "-m",
            text,
        )

    git("branch", "upstream")
    git("branch", "--set-upstream-to=upstream")
    commit("Implement checkout")
    (repo / "dirty.txt").write_text("Uncommitted only\n")
    changed = launch("committed", since + [tap("loom-since-file-tracked.txt", 3.45)], at=4.6)
    assert "loom-since-patch" in changed
    assert changed["loom-since-working"]["label"] == "Working copy · 0 → 1 changed file"
    assert any("Implement checkout" in text for text in texts("committed"))
    assert "loom-since-file-dirty.txt" not in changed
    notices = launch("notices", start)
    assert "loom-choice-git:" + str(repo) in notices
    assert "loom-choice-pr:example/demo#18" in notices
    assert notices["loom-choice-pr:example/demo#18"]["itemSelected"]
    assert "loom-choice-pr:example/demo#17" in notices
    assert "Needs you · 1" in texts("notices")
    only = launch("sessions", start + [tap("loom-inbox-sessions", 2.45)])
    assert "loom-choice-git:" + str(repo) not in only and only["loom-popup-active"]["label"] == "Inbox · 1"
    context = launch("pr-actions", start + [tap("loom-choice-pr:example/demo#18", 2.65, secondary=True)])
    assert context["popup-item-copy"]["label"] == "Copy PR link"
    later = start + [tap("loom-later-pr:example/demo#18", 2.65), tap("popup-item-update", 3.15)]
    assert "loom-choice-pr:example/demo#18" not in launch("later", later)
    assert "loom-choice-pr:example/demo#18" in launch(
        "saved-snooze", start + [tap("loom-inbox-snoozed", 2.6)]
    )
    switch = [
        tap("loom-session-" + target, 2),
        key("i", 2.8, cmd=True, alt=True),
        tap("loom-inbox-since", 3.45),
    ]
    autosaved = launch("leave", switch, at=4.7)
    assert "loom-since-other-" + str(repo) in autosaved
    launch("return", since)
    assert "No new commits" in texts("return")
    commit("Rewrite checkout", True)
    rewritten = launch("rewrite", since)
    assert "History diverged · comparing the two snapshots" in texts("rewrite")
    assert "loom-since-file-tracked.txt" in rewritten
    missing = {
        "id": active,
        "directory": str(repo),
        "at": 1000,
        "branch": "main",
        "head": "a" * 40,
        "changes": 0,
        "pr": "",
        "revision": "",
        "checks": "",
        "review": "",
        "comments": 0,
        "waiting": 0,
    }
    plugin = seeded(out, gui, "expired", {"checkpoints": {"list": [missing]}})
    expired = launch("expired", since, plugin=plugin)
    assert "loom-since-save" in expired and any("isn’t available" in text for text in texts("expired"))
    resume = switch + [tap("loom-since-other-" + str(repo), 4.15), tap("loom-since-resume", 5.05)]
    assert launch("resume", resume, at=6.3)["title-button"]["label"] == "Checkout session"
    # Complete CI while the Inbox tab is hidden. A passing but blocked PR
    # drops out of all three sections. Its next run must still be visible.
    rollup = out / "check-state"
    rollup.write_text("PENDING")
    ci = "pr:example/demo#19"
    checks = start + [tap("loom-later-" + ci, 2.7), tap("popup-item-checks", 3.15)]
    assert "loom-choice-" + ci not in launch("ci-later", checks)
    rollup.write_text("SUCCESS")
    palette = [
        key("e", 1, cmd=True, shift=True),
        tap("loom-all", 1.45),
        {"type": "type", "t": 1.95, "text": "#19"},
    ]
    assert "loom-popup-pr-example/demo#19" in launch("ci-finished", palette)
    rollup.write_text("PENDING")
    assert "loom-choice-" + ci in launch("ci-again", start)
    review = palette + [key("Enter", 3.05, shift=True), tap("popup-item-since", 3.65)]
    result = launch("review", review, at=4.7)
    assert "loom-since-pr" in result and "loom-since-resume" not in result
    assert "example/demo #19" in texts("review")
    opened = launch("inbox-pr", start + [tap("loom-choice-" + ci, 2.75)], at=5.5)
    assert "side-tab-opencode-worktree-sidebar-pr_example_demo_19" in opened
    assert "loom-choice-filter" not in opened
    working = launch("inbox-git", start + [tap("loom-choice-git:" + str(repo), 2.75)], at=5)
    assert "side-tab-opencode-worktree-sidebar-changes" in working
    assert "loom-choice-filter" not in working
