"""Native review actions against a simulated GitHub CLI."""

import json
import subprocess


def check_comments(out, launch, tap, key, repo, env, git):
    assert env["GIT_ALLOW_PROTOCOL"] == "file" and repo.resolve().is_relative_to(out)
    body = out / "comment-test"
    body.write_text("- [ ] Verify tests")
    log = out / "writes"

    def writes():
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    def type_text(value, t):
        return {"type": "type", "text": value, "every": 0.01, "t": t}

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
    launch(
        "open",
        [
            tap("loom-filter-options", 1.7, secondary=True),
            tap("popup-item-prs", 2.2),
            tap("loom-pr-example/demo#17", 4),
            tap("loom-preview-conversation", 5.4),
        ],
        7,
    )
    confirm = "loom-write-confirm"
    start = [tap("loom-pr-comment", 2.7), type_text("Check cache limits", 3.4)]
    (out / "deny").touch()
    failed = launch("failure", start + [tap(confirm, 4.2)], 6)
    assert "loom-inline-editor" in failed
    assert (
        failed["loom-pr-comment"]["rect"][1]
        < failed["loom-inline-editor"]["rect"][1]
        < failed["loom-fold-comment-sample"]["rect"][1]
    )
    assert "Posting denied" in failed["loom-write-error"]["text"] and not writes()
    (out / "deny").touch()
    launch(
        "retry",
        start
        + [tap(confirm, 4.2), tap("loom-write-cancel", 5.4), tap("loom-pr-comment", 6), tap(confirm, 6.7)],
        9,
    )
    assert writes() == [["comment", "Check cache limits"]], writes()
    expand = [tap("loom-fold-comment-sample", 2.2)]
    launch("task", expand + [tap("loom-pr-task-sample-0", 2.7)], 6)
    assert body.read_text() == "- [x] Verify tests"
    launch(
        "edit",
        expand
        + [
            tap("loom-pr-edit-sample", 2.7),
            key("a", 3.4, cmd=True),
            type_text("Verified", 3.7),
            key("Enter", 4.6, cmd=True),
        ],
        7,
    )
    assert body.read_text() == "Verified"
    launch("cancel", expand + [tap("loom-pr-delete-sample", 2.7), tap("loom-write-cancel", 3.5)], 5)
    assert len(writes()) == 3
    launch("delete", expand + [tap("loom-pr-delete-sample", 2.7), tap(confirm, 3.5)], 6)
    assert writes()[-1] == ["delete", ""]
    launch(
        "reply",
        [
            tap("loom-preview-threads", 2.7),
            tap("loom-pr-reply-thread2", 3.5),
            type_text("Rechecked", 4.2),
            tap(confirm, 5),
        ],
        7,
    )
    assert writes()[-1] == ["reply", "Rechecked"]
    state = out / "thread-state"
    state.write_text("waiting")
    inbox = "loom-choice-pr:example/demo#17"
    waiting = launch("waiting", [key("i", 3.5, cmd=True, alt=True)], 5.5)
    assert inbox in waiting and "Awaiting your reply" in (out / "waiting/tree.json").read_text()
    resolved = launch(
        "resolve",
        [tap("loom-pr-resolve-thread2", 2.7), key("i", 5.8, cmd=True, alt=True)],
        7.5,
    )
    assert writes()[-1] == ["resolve", ""] and len(writes()) == 6
    assert state.read_text() == "resolved" and "loom-choice-filter" in resolved
    assert inbox not in resolved
    state.unlink()
    launch(
        "reopen",
        [
            tap("loom-threads-resolved", 2.7),
            tap("loom-fold-thread5", 3.3),
            tap("loom-pr-resolve-thread5", 4),
        ],
        7,
    )
    assert writes()[-1] == ["reopen", ""]
    git("switch", "-c", "test")
    (out / "suggestion").write_bytes(subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, env=env))
    commit = [tap("loom-pr-suggest-reply2-0", 2.9)]
    (out / "changed-line").touch()
    launch("stale", commit, 6)
    assert "code changed" in (out / "stale/tree.json").read_text() and len(writes()) == 7
    (out / "changed-line").unlink()
    launch("committed", commit, 6)
    assert writes()[-1] == ["suggestion", "// cache\nreplacement\n"]
    launch("agent", [tap("loom-fix-thread2", 3)], 6)
    assert "Address the attached review feedback" in (out / "agent/tree.json").read_text()
    assert len(writes()) == 8
    attached = launch("attach-thread", [tap("loom-attach-thread2", 3)], 5)
    assert "loom-thread-copy-thread2" in attached
    assert any(k and k.startswith("quote-chip-") for k in attached)
    assert "example/demo#17:" in (out / "attach-thread/tree.json").read_text()
    launch(
        "reply-resolve",
        [tap("loom-pr-reply-thread2", 3), type_text("Done", 3.8), tap("loom-write-alternative", 4.5)],
        7,
    )
    assert writes()[-2:] == [["reply", "Done"], ["resolve", ""]]
    arriving = out / "reply-on-refresh"
    arriving.touch()
    before = writes()
    refreshed = launch(
        "incoming-reply",
        [
            tap("loom-pr-reply-thread2", 2.7),
            type_text("Still checking", 3.4),
            tap("loom-preview-refresh", 4.1),
        ],
        6,
    )
    assert "loom-comment-link-incoming" in refreshed
    assert "loom-inline-editor" in refreshed
    assert "Still checking" in (out / "incoming-reply/tree.json").read_text()
    assert writes() == before
    # The new reply is on screen now, so the same form can resolve the thread.
    arriving.unlink(missing_ok=True)
    arriving.touch()
    launch(
        "read-then-resolve",
        [
            tap("loom-pr-reply-thread2", 2.7),
            key("a", 3.2, cmd=True),
            type_text("Agreed", 3.4),
            tap("loom-preview-refresh", 4.1),
            tap("loom-write-alternative", 5.6),
        ],
        8,
    )
    assert writes()[len(before) :] == [["reply", "Agreed"], ["resolve", ""]]
