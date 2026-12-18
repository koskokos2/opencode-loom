"""Use only disposable GitHub data and an isolated composer."""

import json


def check_diff_review(out, env, launch, tap, key):
    assert env["GIT_ALLOW_PROTOCOL"] == "file"
    env["OPENCODE_BROWSER_LIVE_TEST"] = "1"
    (out / "diff-head").write_text("a" * 40)
    (out / "decision-test").write_text("review")
    assert "plugin-trust-cap-embeds" in launch("discover")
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
        "diff",
        [
            tap("loom-options", 1.7),
            tap("popup-item-prs", 2.2),
            tap("loom-pr-example/demo#17", 4),
            tap("loom-preview-files", 5.5),
        ],
        13,
    )
    assert (out / "pr-diffs").exists()

    def click(x, y, t):
        return {"type": "tap", "x": x, "y": y, "t": t}

    selection = [click(736, 220, 5)]
    launch("selection", selection, 7)
    draft = selection + [
        click(930, 253, 5.6),
        {"type": "type", "text": "Check the limit", "every": 0.01, "t": 6.4},
        key("Enter", 7, cmd=True),
    ]
    launch(
        "comment",
        draft
        + [
            key("Enter", 8),
            tap("side-tab-opencode-worktree-sidebar-prs", 9.5),
            tap("loom-preview-open", 10.5),
            tap("loom-detail-actions", 12),
            tap("popup-item-approve", 12.6),
            tap("loom-write-confirm", 13.5),
            tap("side-tab-opencode-worktree-sidebar-changes_example_demo_17", 15.5),
        ],
        18,
    )
    reviews = [json.loads(l) for l in (out / "decisions-log").read_text().splitlines()]
    assert len(reviews) == 1 and "event=APPROVE" in reviews[0][1] and "commit_id=" + "a" * 40 in reviews[0][1]
    launch("explain", [click(1125, 144, 5)], 7)
    assert (
        "Pull request example/demo#17, as GitHub's diff shows it" in (out / "explain/tree.json").read_text()
    )
    launch("mark", [click(1090, 144, 5)], 8)
    assert (out / "viewed-log").read_text().splitlines() == ["viewed"]
    args = json.loads((out / "line-comment").read_text())
    assert (
        "line=3" in args
        and "side=RIGHT" in args
        and "body=Check the limit" in args
        and "commit_id=" + "a" * 40 in args
    )
