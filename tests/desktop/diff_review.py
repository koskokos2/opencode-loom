"""Use only disposable GitHub data and an isolated composer."""

import json
import shutil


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
    panel = launch(
        "diff",
        [
            tap("loom-filter-options", 1.7, secondary=True),
            tap("popup-item-prs", 2.2),
            tap("loom-pr-example/demo#17", 4),
            tap("loom-preview-files", 5.5),
        ],
        18,
    )
    assert (out / "pr-diffs").exists()
    source = panel["loom-diff-source"]["rect"]
    refresh = panel["loom-diff-reload"]["rect"]
    assert source[1] == refresh[1] and source[0] + source[2] + 12 < refresh[0]

    def click(x, y, t):
        return {"type": "tap", "x": x, "y": y, "t": t}

    selection = [click(736, 220, 5)]
    launch("selection", selection, 7)
    # Click the selection's Copy button and intercept the host destination.
    # Do not issue a system copy shortcut or access the real clipboard.
    plugin = out / "copy-probe"
    shutil.copytree(out / "plugin/gui", plugin)
    changes = plugin / "changes.js"
    source = changes.read_text()
    assert source.count("System.CopyText(message.text)") == 1
    changes.write_text(
        source.replace(
            "System.CopyText(message.text)", 'Dialog.AlertAsync({title:"Selected line",body:message.text})'
        )
    )
    assert "System.CopyText" not in changes.read_text()
    launch("copy-probe-result", selection + [click(1126, 253, 5.9)], 8, plugin=plugin)
    copied = json.loads((out / "copy-probe-result/tree.json").read_text())["elements"]
    assert any(row.get("text") == "export const size3 = 3" for row in copied)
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
    launch("mark", [click(1070, 144, 5)], 8)
    assert (out / "viewed-log").read_text().splitlines() == ["viewed"]
    args = json.loads((out / "line-comment").read_text())
    assert (
        "line=3" in args
        and "side=RIGHT" in args
        and "body=Check the limit" in args
        and "commit_id=" + "a" * 40 in args
    )
    repo = out / "checkout"
    (repo / "local.txt").write_text("Local changes\n")
    local = launch("four-tabs", [tap("loom-changes-" + str(repo), 4)], 9)
    prefix = "side-tab-opencode-worktree-sidebar-"
    for tab in ["prs", "pr_example_demo_17", "changes_example_demo_17", "changes"]:
        assert prefix + tab in local, tab
    for name, events in [
        ("local-restart", []),
        ("review-return", [tap(prefix + "changes_example_demo_17", 3.5)]),
    ]:
        rows = launch(name, events, 8)
        assert "loom-retry-embed" not in rows
        assert ("loom-diff-source" in rows) == (name == "review-return")
        embeds = [
            e
            for e in json.loads((out / name / "tree.json").read_text())["elements"]
            if e.get("key", "").startswith("plugin-embed-")
        ]
        assert len(embeds) == 1 and embeds[0]["rect"][3] > 100
        assert "Pull request example/demo#17" in rows["prompt"]["text"]
    assert len((out / "decisions-log").read_text().splitlines()) == 1
    another = launch(
        "two-repositories",
        [
            tap(prefix + "prs", 3.5),
            tap("loom-preview-back", 4.1),
            tap("loom-pr-search", 4.8),
            {"type": "type", "text": "https://github.com/example/second/pull/17", "t": 5.2, "every": 0.012},
            key("Enter", 6.3),
            tap("loom-preview-open", 8.7),
        ],
        11,
    )
    for tab in ["pr_example_demo_17", "pr_example_second_17", "changes", "changes_example_demo_17"]:
        assert prefix + tab in another
    assert "Second repository" in (out / "two-repositories/tree.json").read_text()
    assert "Pull request example/demo#17" in another["prompt"]["text"]
