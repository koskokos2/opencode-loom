"""All review decisions go to a local gh fixture, with the exact arguments recorded."""

import json
import shutil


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
        opener = [tap("loom-preview-" + choice, 2.7), *events]
        return launch(name, opener + ([] if choice == "reopen" else [tap(confirm, 5)]), 7)

    scenario.write_text("stale")
    assert "loom-write-error" in action("stale", "approve") and not calls()
    scenario.write_text("review")
    launch("approve", [tap("loom-preview-approve", 2.7), tap(confirm, 4)], 7)
    assert "event=APPROVE" in calls()[-1][1] and "commit_id=" + "a" * 40 in calls()[-1][1]
    scenario.write_text("pending")
    launch(
        "request",
        [
            tap("loom-preview-request", 3.2),
            {"type": "type", "text": "Recheck expiry", "t": 4, "every": 0.015},
            tap("loom-write-cancel", 4.8),
            tap("loom-preview-request", 5.5),
            tap(confirm, 6.8),
        ],
        9,
    )
    assert len(calls()) == 2
    assert "event=REQUEST_CHANGES" in calls()[-1][1] and "body=Recheck expiry" in calls()[-1][1]
    assert "repos/example/demo/pulls/17/reviews/99/events" in calls()[-1][1]
    scenario.write_text("draft")
    # The draft notice shares the blocker band with the wrong-branch notice, so open the summary first.
    launch(
        "mark-ready",
        [tap("loom-preview-blocker-summary", 2.7), tap("loom-preview-ready", 3.3), tap(confirm, 4.4)],
        7.4,
    )
    assert calls()[-1][0] == "ready"
    # A behind branch shares the blocker band with the wrong-branch notice. Its
    # caret picks the method that Update then uses.
    scenario.write_text("behind")
    launch(
        "update",
        [
            tap("loom-preview-blocker-summary", 2.7),
            tap("loom-preview-update-method", 3.3),
            tap("popup-item-update-rebase", 3.9),
            tap("loom-preview-update", 4.6),
        ],
        7,
    )
    assert "method=REBASE" in calls()[-1][1]
    scenario.write_text("review")
    action("close", "close")
    assert calls()[-1][0] == "close"
    scenario.write_text("closed")
    action("reopen", "reopen")
    assert calls()[-1][0] == "reopen"
    scenario.write_text("checks")
    folded = launch("checks-folded", [tap("loom-preview-checks", 2.7)], 5)
    assert folded["loom-passed-checks"]["label"] == "Show 1 passed check"
    assert "loom-check-name-35" not in folded and "loom-check-logs-34" in folded
    assert "1m 6s" in (out / "checks-folded/tree.json").read_text()
    fixture = out / "log-reader"
    shutil.copytree(out / "plugin/gui", fixture)
    checks = fixture / "pr-checks.js"
    assert "ctx.services.System.OpenExternal(url)" in checks.read_text()
    checks.write_text(
        checks.read_text().replace(
            "ctx.services.System.OpenExternal(url)", "ctx.services.Toast.Show({title:url})"
        )
    )
    launch("job-link", [tap("loom-check-logs-34", 3)], 4, plugin=fixture)
    assert (
        "https://github.com/example/demo/actions/runs/56/job/34" in (out / "job-link/tree.json").read_text()
    )
    shown = launch("checks-expanded", [tap("loom-passed-checks", 3)], 5)
    assert "loom-check-name-35" in shown and "loom-rerun-35" not in shown
    for run in ["34", "failed", "all"]:
        checked = launch(
            "run-" + run,
            [tap("loom-preview-checks", 2.7), tap("loom-rerun-" + run, 3.5)]
            + ([tap(confirm, 4.4)] if run == "all" else []),
            6,
        )
        # Re-run jobs count as pending until GitHub lists the new ones, so re-running all leaves none passed.
        assert checked["loom-preview-checks"]["label"] == ("Checks · 0/2" if run == "all" else "Checks · 1/2")
        assert calls()[-1][0] == "rerun"
        assert ("--failed" in calls()[-1][1]) == (run == "failed")
        assert ("--job" in calls()[-1][1]) == (run == "34")
    scenario.write_text("uncertain")
    options = [tap("loom-merge-method", 3.7), tap("popup-item-method-squash", 4.1), tap("loom-delete-branch", 4.5)]
    pending = launch(
        "uncertain",
        [
            tap("loom-preview-merge", 2.7),
            *options,
            tap(confirm, 5),
            key("i", 6.8, cmd=True, alt=True),
        ],
        9,
    )
    assert "loom-choice-pr:example/demo#17" in pending
    assert "Merge requested for #17 · awaiting confirmation" in (out / "uncertain/tree.json").read_text()
    assert calls()[-1][0] == "merge" and "merge_method=squash" in calls()[-1][1]
    scenario.write_text("merge")
    action("merged", "merge", options)
    assert [c[0] for c in calls()][-2:] == ["merge", "delete"]
    assert calls()[-1][1][-1] == "repos/example/demo/git/refs/heads/test"
    assert len(calls()) == 12
