"""Native dashboard with overlapping local, GitHub and Linear results."""

import json
import shutil
import subprocess


def check_dashboard(out, env, repo, launch, tap, key):
    def git(*args):
        return subprocess.check_output(["git", *args], env=env, cwd=repo)

    def checkout():
        return [git("status", "--porcelain"), git("rev-parse", "HEAD"), git("branch", "--show-current")]

    def texts(name):
        return [e.get("text") for e in json.loads((out / name / "tree.json").read_text())["elements"]]

    before = checkout()
    assert "plugin-trust-enable" in launch("discover")
    launch(
        "trust",
        [
            tap("plugin-trust-enable", 1.4),
            key(",", 2, cmd=True),
            tap("new-nav-mode-sessions", 2.5),
            key("Escape", 3),
        ],
    )
    main = "loom-pr-example/demo#17"
    side = launch("queue", [tap("loom-filter-options", 1.5, secondary=True), tap("popup-item-prs", 2)], 5)
    assert main in side and "loom-source-activity" in side
    combined = launch(
        "combined",
        [tap("loom-source-mine", 1.8), tap("loom-source-requested", 2.25), tap("loom-source-activity", 2.8)],
        5,
    )
    assert "loom-pr-example/demo#21" in combined and "loom-pr-example/demo#18" in combined
    assert texts("combined").count("Demo PR") == 1
    assert "Ready to merge · 2" in texts("combined")
    assert "loom-branch-pr-" + str(out / "refunds") in combined
    narrow = launch("preview", [tap(main, 2.8)], 5)
    assert "loom-preview-title" in narrow and "loom-preview-back" in narrow
    assert "loom-threads-you" in narrow and "loom-fold-thread2" in narrow
    assert narrow["loom-preview-approve"]["rect"][1] == narrow["loom-preview-request"]["rect"][1]
    assert narrow["loom-preview-title"]["rect"][0] == narrow["loom-preview-branch"]["rect"][0]
    fixture = out / "avatar-reader"
    shutil.copytree(out / "plugin/gui", fixture)
    author = fixture / "pr-author.js"
    assert "src: url," in author.read_text()
    author.write_text(
        author.read_text().replace(
            "src: url,",
            'src:"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",',
        )
    )
    (out / "avatars").touch()
    launch("portraits", [{"type": "move", "t": 3, "key": "loom-preview-reviewer-0"}], 5, plugin=fixture)
    (out / "avatars").unlink()
    nodes = json.loads((out / "portraits/tree.json").read_text())["elements"]
    # The header names the author without a portrait; commenters and reviewers have one.
    for login in ["test", "guest"]:
        assert any(e.get("label") == "Avatar: " + login for e in nodes), login
    assert any(e.get("role") == "tooltip" for e in nodes)
    split = launch("split", [tap("loom-full-width-side", 2.5)], 5)
    assert "loom-preview-reviewer-0" in split and "loom-preview-reviewers" not in split
    assert "loom-preview-title" in split and "loom-pr-search" in split
    assert any("1 unread" in (text or "") for text in texts("split"))
    assert split["loom-preview-conversation"]["label"] == "Conversation · 0/1"
    assert split["loom-preview-threads"]["rect"][3] == 34
    divider = "loom-pr-split-divider"
    width = split["split-first"]["rect"][2]
    wider = launch(
        "wider",
        [
            tap(divider, 2.7),
            key("ArrowRight", 3, shift=True),
            tap("loom-preview-conversation", 3.4),
            tap("loom-comment-sample", 3.85),
        ],
        5.5,
    )
    assert wider["split-first"]["rect"][2] > width
    assert wider["loom-fold-comment-sample"]["label"] == "Expand comment"
    assert wider["loom-preview-conversation"]["label"] == "Conversation · 1"
    assert not any("1 unread" in (text or "") for text in texts("wider"))
    alternate = launch(
        "other-preview", [tap("loom-pr-example/demo#21", 3), tap("loom-preview-description", 4)], 5.5
    )
    assert alternate["loom-preview-title"]["label"] == "Example 21"
    restored_preview = launch("return-preview", [tap(main, 3)], 5)
    assert restored_preview["loom-fold-comment-sample"]["label"] == "Expand comment"
    collapsed = launch("collapsed", [tap("loom-pr-group-needs", 3)], 5)
    assert "loom-pr-example/demo#21" not in collapsed
    ordered = launch("sort", [tap("loom-pr-sort", 2.35), tap("popup-item-oldest", 2.75)])
    assert "loom-pr-group-needs" not in ordered and main in ordered
    assert ordered["split-first"]["rect"][2] == wider["split-first"]["rect"][2]
    scrolled = launch(
        "scrolled",
        [{"type": "scroll", "x": 210, "y": 410, "dy": -940, "t": 2.5, "dur": 0.5}],
        4.5,
        exact=True,
    )
    assert main not in scrolled or scrolled[main]["rect"][1] < 0
    restored = launch("restored")

    def visible(tree):
        return {
            k for k, e in tree.items() if k and k.startswith("loom-pr-example/") and 125 <= e["rect"][1] < 770
        }

    assert len(visible(scrolled) & visible(restored)) >= 5
    count = len((out / "detail-reads").read_text().splitlines())
    detail = launch("detail", [tap("loom-preview-open", 2.5)], 5)
    assert "loom-detail-title" in detail
    assert detail["loom-detail-title"]["rect"][0] == detail["loom-detail-branch"]["rect"][0]
    assert len((out / "detail-reads").read_text().splitlines()) == count + 1
    before_lists = (out / "list-reads").read_text()
    # The PR is read on opening, again by itself 30 seconds later, and once more by Refresh, which only works when the
    # automatic read has finished.
    hidden = launch(
        "hidden", [tap("loom-detail-conversation", 2.3), tap("loom-detail-refresh", 35)], 37, exact=True
    )
    assert hidden["loom-fold-comment-sample"]["label"] == "Expand comment"
    # Inbox reads both lists once after launch. The hidden dashboard adds none.
    added = (out / "list-reads").read_text().removeprefix(before_lists).split()
    assert sorted(added) == ["mine", "requested"]
    assert len((out / "detail-reads").read_text().splitlines()) == count + 4
    back = launch(
        "back", [tap("side-tab-opencode-worktree-sidebar-prs", 2.1), tap("loom-preview-back", 2.75)], 5
    )
    assert "loom-pr-search" in back and "loom-preview-title" not in back
    other = "https://github.com/example/second/pull/17/files"
    link = launch(
        "link",
        [
            tap("loom-pr-search", 2.3),
            {"type": "type", "text": other, "every": 0.012, "t": 2.6},
            key("Enter", 3.6),
        ],
        5.7,
    )
    assert "loom-preview-title" in link and "example/second #17" in texts("link")
    both = launch("another", [tap("loom-preview-open", 2.6)], 5)
    for repo_name in ["demo", "second"]:
        assert f"side-tab-opencode-worktree-sidebar-pr_example_{repo_name}_17" in both
    # The title row shows the repository and the number side by side.
    assert {"second", "#17"} <= set(texts("another"))
    assert both["loom-detail-title"]["label"] == "Second repository"
    (out / "fail-once").touch()
    failed = launch("failed")
    assert "loom-detail-title" not in failed and any("rate limit" in (s or "") for s in texts("failed"))
    (out / "fail-once").touch()
    retry = launch("retry", [tap("loom-detail-refresh", 2.6)], 5)
    assert retry["loom-detail-title"]["label"] == "Second repository"
    local = launch("local", [tap("loom-branch-pr-" + str(out / "refunds"), 2.4)], 5)
    assert local["loom-detail-title"]["label"] == "Demo PR"
    assert local["loom-detail-copy-link"]["label"] == "Copy link"
    assert local["loom-detail-copy-branch"]["label"] == "Copy branch name"
    assert local["loom-fold-comment-sample"]["label"] == "Expand comment"
    (out / "fail-page").touch()
    older = "loom-older-conversation"
    retried = launch("older", [tap(older, 2.6), tap(older, 3.8), tap("loom-comment-reply1", 5)], 6)
    assert retried["loom-fold-comment-reply1"]["label"] == "Expand comment" and older not in retried
    (out / "older-reads").unlink()
    reopened = launch("older-again", [tap(older, 2.6), tap("loom-detail-refresh", 4)], 5.5)
    # Refresh reads the loaded older comments again too, as they may have been edited or deleted.
    assert len((out / "older-reads").read_text().splitlines()) == 2
    assert reopened["loom-fold-comment-reply1"]["label"] == "Expand comment"
    threads = launch("threads", [tap("loom-detail-threads", 2.5), tap("loom-older-thread2", 3.4)], 5)
    assert "loom-older-thread2" not in threads and "loom-fold-thread5" not in threads
    assert threads["loom-thread-copy-thread2"]["label"] == "Copy path"
    assert threads["loom-thread-diff-thread2"]["label"] == "View diff"
    assert "TS" in texts("threads") and "loom-attach-thread2" in threads
    assert "Discussion item 3." in texts("threads")
    resolved = launch("resolved", [tap("loom-fold-thread2", 2.6), tap("loom-threads-resolved", 3.2)], 5)
    assert "loom-fold-thread5" in resolved and resolved["loom-fold-thread2"]["label"] == "Expand"
    assert resolved["loom-fold-thread5"]["label"] == "Expand"
    reviewers = launch("reviewers", [{"type": "move", "t": 2.8, "key": "loom-detail-reviewer-0"}], 5)
    assert "Review required" in reviewers["loom-detail-status"]["text"]
    # Above 420 points each reviewer is named, with the status in its label and card.
    assert "loom-detail-reviewer-0" in reviewers and "loom-detail-reviewers" not in reviewers
    nodes = json.loads((out / "reviewers/tree.json").read_text())["elements"]
    labels = "\n".join(s for e in nodes for s in (e.get("text"), e.get("label")) if s)
    for label in ("Code owner review requested from the team", "Review requested", "Approved"):
        assert label in labels, labels
    (out / "new-reply").touch()
    incoming = launch("incoming")
    assert incoming["loom-threads-seen"]["label"] == "Mark seen"

    def one_line(tree):
        keys = [k for k in tree if k and (k.startswith("loom-threads-") or k in ("loom-fix-all", "loom-ask-all", "loom-thread-files"))]
        middles = [tree[k]["rect"][1] + tree[k]["rect"][3] / 2 for k in keys if k != "loom-threads-empty"]
        return max(middles) - min(middles) < 2

    assert one_line(incoming)
    # The fixture has one open thread, so count it twice to show the bulk actions.
    bulk = out / "bulk-actions"
    shutil.copytree(out / "plugin/gui", bulk)
    source = bulk / "pr-threads.js"
    listed = "visible.filter((t) => !t.resolved)"
    assert listed in source.read_text()
    source.write_text(source.read_text().replace(listed, "visible.flatMap((t) => (t.resolved ? [] : [t, t]))"))
    icons = launch("thread-actions", plugin=bulk)
    for name in ["loom-fix-all", "loom-ask-all", "loom-threads-seen"]:
        assert icons[name]["rect"][2] <= 28 and icons[name]["label"], icons[name]
    assert one_line(icons)
    # Without room for the rail, the files button stays and opens the list in a popover.
    menu = launch("files-menu", [tap("loom-thread-files", 2.6)], 4)
    assert "loom-thread-rail" not in menu and "loom-thread-file-0" in menu
    assert one_line(menu) and "cache.ts" in texts("files-menu")
    picked = launch("files-pick", [tap("loom-thread-files", 2.6), tap("loom-thread-file-0", 3.4)], 5)
    assert "loom-thread-file-0" not in picked and "loom-fold-thread2" in picked
    marked = launch("seen", [tap("loom-threads-seen", 2.6)], 4)
    assert "loom-threads-seen" not in marked
    seen = launch("still-seen")
    assert "loom-threads-seen" not in seen
    x, y, w, h = seen["side-resize"]["rect"]
    drag = {"type": "drag", "t": 2.6, "x": x + w / 2, "y": y + h / 2, "dx": 120, "dy": 0, "dur": 0.5}
    thin = launch("thin-tabs", [drag], 4)
    assert thin["side-panel"]["rect"][2] <= 420
    assert thin["loom-detail-threads"]["label"] == seen["loom-detail-threads"]["label"]
    assert thin["loom-detail-threads"]["rect"][2] < seen["loom-detail-threads"]["rect"][2]
    assert "loom-detail-actions" not in thin
    assert thin["loom-detail-approve"]["rect"][1] == thin["loom-detail-request"]["rect"][1]
    assert thin["loom-detail-approve"]["rect"][3] == 20
    # Filters keep their labels and wrap on a thin panel.
    assert thin["loom-threads-you"]["rect"][1] == thin["loom-threads-others"]["rect"][1]
    assert "Threads" in texts("still-seen") and "Threads" not in texts("thin-tabs")
    wide = launch("wide-tabs", [key("f", 2.6, cmd=True, alt=True)], 4, plugin=bulk)
    assert "Threads" in texts("wide-tabs") and "loom-collapse" in wide
    assert wide["loom-fix-all"]["rect"][2] > 40 and one_line(wide)
    assert checkout() == before
