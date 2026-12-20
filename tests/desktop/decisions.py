"""All review decisions go to a local gh fixture, with the exact arguments recorded."""

import json


def check_decisions(out, launch, tap, key):
    scenario = out / "decision-test"
    log = out / "decisions-log"
    scenario.write_text("review")

    def calls():
        return [json.loads(row) for row in log.read_text().splitlines()] if log.exists() else []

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
        "preview",
        [
            tap("loom-filter-options", 1.7, secondary=True),
            tap("popup-item-prs", 2.2),
            tap("loom-pr-example/demo#17", 4),
        ],
        6,
    )
    confirm = "loom-write-confirm"

    def action(name, choice, events=()):
        return launch(
            name,
            [tap("loom-preview-actions", 2.7), tap("popup-item-" + choice, 3.2), *events, tap(confirm, 5)],
            7,
        )

    scenario.write_text("stale")
    assert "loom-write-error" in action("stale", "approve") and not calls()
    scenario.write_text("review")
    action("approve", "approve")
    assert "event=APPROVE" in calls()[-1][1] and "commit_id=" + "a" * 40 in calls()[-1][1]
    scenario.write_text("pending")
    launch(
        "request",
        [
            tap("loom-preview-actions", 2.7),
            tap("popup-item-request", 3.2),
            {"type": "type", "text": "Recheck expiry", "t": 4, "every": 0.015},
            tap("loom-write-cancel", 4.8),
            tap("loom-preview-actions", 5.5),
            tap("popup-item-request", 6),
            tap(confirm, 6.8),
        ],
        9,
    )
    assert len(calls()) == 2
    assert "event=REQUEST_CHANGES" in calls()[-1][1] and "body=Recheck expiry" in calls()[-1][1]
    assert "repos/example/demo/pulls/17/reviews/99/events" in calls()[-1][1]
    scenario.write_text("draft")
    action("mark-ready", "ready")
    assert calls()[-1][0] == "ready"
    scenario.write_text("review")
    action("update", "update", [tap("loom-method-rebase", 4)])
    assert "method=REBASE" in calls()[-1][1]
    action("close", "close")
    assert calls()[-1][0] == "close"
    scenario.write_text("closed")
    action("reopen", "reopen")
    assert calls()[-1][0] == "reopen"
    scenario.write_text("checks")
    for run in ["34", "failed", "all"]:
        checked = launch(
            "run-" + run,
            [tap("loom-preview-checks", 2.7), tap("loom-rerun-" + run, 3.5), tap(confirm, 4.4)],
            6,
        )
        assert checked["loom-preview-checks"]["label"] == "Checks · 0/1"
        assert calls()[-1][0] == "rerun"
        assert ("--failed" in calls()[-1][1]) == (run == "failed")
        assert ("--job" in calls()[-1][1]) == (run == "34")
    scenario.write_text("uncertain")
    options = [tap("loom-method-squash", 3.9), tap("loom-delete-branch", 4.4)]
    pending = launch(
        "uncertain",
        [
            tap("loom-preview-actions", 2.7),
            tap("popup-item-merge", 3.2),
            *options,
            tap(confirm, 5),
            key("i", 6.8, cmd=True, alt=True),
        ],
        9,
    )
    assert "loom-choice-pr:example/demo#17" in pending
    assert "Awaiting merge confirmation" in (out / "uncertain/tree.json").read_text()
    assert calls()[-1][0] == "merge" and "merge_method=squash" in calls()[-1][1]
    scenario.write_text("merge")
    action("merged", "merge", options)
    assert [c[0] for c in calls()][-2:] == ["merge", "delete"]
    assert calls()[-1][1][-1] == "repos/example/demo/git/refs/heads/test"
    assert len(calls()) == 12
