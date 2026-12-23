"""Review a long discussion in a native preview, restart and insert earlier comments."""

import json
import shutil
from functools import partial


def check_reader(out, launch, tap, key):
    (out / "long-reader").touch()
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
    preview = launch(
        "preview",
        [
            tap("loom-filter-options", 1.6, secondary=True),
            tap("popup-item-prs", 2.2),
            tap("loom-pr-example/demo#17", 4),
            tap("loom-preview-description", 5.2),
        ],
        6,
    )
    assert "loom-preview-conversation" in preview

    def texts(name):
        return [e.get("text") for e in json.loads((out / name / "tree.json").read_text())["elements"]]

    assert "Warning" in texts("preview")
    assert "Basic checks" in texts("preview") and "Verify expiry" in texts("preview")
    # The header stands in while the rest of the PR is still on its way.
    (out / "slow-details").touch()
    early = launch("early-header", at=6, until="Loading reviews and checks")
    (out / "slow-details").unlink()
    shown = texts("early-header")
    assert "Early " in shown and "Early description" in shown, shown
    assert "Loading reviews and checks" in shown
    assert "loom-preview-conversation" not in early
    # Record links in a toast, never open the system browser in this test.
    fixture = out / "link-reader"
    shutil.copytree(out / "plugin/gui", fixture)
    code = fixture / "pr-reader.js"
    source = code.read_text()
    assert "markdownRenderer(System," in source
    code.write_text(
        source.replace(
            "markdownRenderer(System,",
            "markdownRenderer({OpenExternal: href=>ctx.services.Toast.Show({title:href})},",
        )
    )
    elements = json.loads((out / "preview/tree.json").read_text())["elements"]
    x, y, _, _ = next(
        e["rect"] for e in elements if (e.get("text") or "").startswith("See ") and "a12bc34" in e["text"]
    )
    for index, (offset, expected) in enumerate(
        ((74, "reviewer"), (143, "example/demo/issues/17"), (230, "example/demo/commit/a12bc34"))
    ):
        name = f"reference-{index}"
        launch(name, [{"type": "tap", "x": x + offset, "y": y + 10, "t": 3}], 4, plugin=fixture)
        assert "https://github.com/" + expected in texts(name), texts(name)[-10:]
    # Supply an embedded image instead of making a network request.
    module = fixture / "pr-markdown.js"
    source = module.read_text()
    assert "src: block.src" in source
    module.write_text(
        source.replace(
            "src: block.src",
            'src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="',
        )
    )
    flag = out / "markdown-edges"
    flag.touch()
    launch("image", plugin=fixture)
    tree = json.loads((out / "image/tree.json").read_text())["elements"]
    x, y, w, h = next(e["rect"] for e in tree if e.get("label") == "View image · Badge")
    launch(
        "image-link",
        [{"type": "tap", "x": x + w / 2, "y": y + h / 2, "t": 3}, tap("loom-linked-image", 4)],
        5,
        plugin=fixture,
    )
    assert "https://github.com/example/demo/issues/42" in texts("image-link")
    flag.unlink()
    # Exercise real avatar fields and replace only the network image.
    author = fixture / "pr-author.js"
    assert "src: url," in author.read_text()
    author.write_text(
        author.read_text().replace(
            "src: url,",
            'src:"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",',
        )
    )
    (out / "avatars").touch()
    launch = partial(launch, plugin=fixture)

    def portraits(name):
        nodes = json.loads((out / name / "tree.json").read_text())["elements"]
        avatars = [
            e
            for e in nodes
            if e.get("label") == ("Avatar: test" if name.startswith("thread-") else "Avatar: reviewer")
            and e["rect"][2] == 20
        ]
        assert 0 < len(avatars) < (24 if name.startswith("thread-") else 40), (name, len(avatars))
        return [e["rect"] for e in avatars if 100 < e["rect"][1] < 760]

    opened = launch("discussion", [tap("loom-preview-conversation", 3)], 5)
    assert opened["loom-preview-conversation"]["label"] == "Conversation · 0/48"
    rows = json.loads((out / "discussion/tree.json").read_text())["elements"]

    def left(text):
        return next(
            e["rect"][0]
            for e in rows
            if e.get("text") == text
            and e["rect"][0] > 700
            and e["rect"][1] > opened["loom-comments-read"]["rect"][1]
        )

    assert left("reviewer") == left("Review comment 12. Check the cache expiry time.")
    assert left("R") < left("reviewer")
    # The first commenter has no photo; the second is a 20-point image.
    assert any(
        abs(y - opened["loom-fold-comment-item13"]["rect"][1]) < 3 for _, y, _, _ in portraits("discussion")
    )
    assert "loom-comment-link-item12" in opened and "loom-attach-item12" in opened
    assert "ctx.services.System.OpenExternal(c.url)" in author.read_text()
    author.write_text(
        author.read_text().replace(
            "ctx.services.System.OpenExternal(c.url)", "ctx.services.Toast.Show({title:c.url})"
        )
    )
    launch("comment-link", [tap("loom-comment-link-item12", 3)], 4, plugin=fixture)
    assert "https://github.com/example/demo/pull/17#discussion_r1" in texts("comment-link")
    read = launch("mark-all", [tap("loom-comments-read", 3)], 4.2)
    assert "loom-comments-read" not in read and "loom-attach-item12" not in read
    assert read["loom-fold-comment-item12"]["label"] == "Expand comment"
    assert "toast-action-0" in read
    expanded = launch("expand-comment", [tap("loom-fold-comment-item12", 3)], 4.5)
    assert "loom-attach-item12" in expanded

    def visible(tree):
        return {
            k for k, v in tree.items() if k and k.startswith("loom-comment-link-item") and 100 < v["rect"][1] < 750
        }

    first = visible(opened)
    assert first
    wheel = {"type": "scroll", "x": 995, "y": 490, "dy": -1230, "dur": 0.6, "t": 3}
    scrolled = visible(launch("down", [wheel], 6))
    assert portraits("down")
    assert scrolled and not first.intersection(scrolled), (first, scrolled)
    (out / "insert").touch()
    restored = visible(launch("restored", [], 5))
    assert portraits("restored")
    assert len(scrolled.intersection(restored)) >= 5, (scrolled, restored)
    assert visible(launch("restored-again", [], 5)) == restored
    end = launch("bottom", [{**wheel, "dy": -12000}], 5)
    assert "loom-comment-link-item59" in end and portraits("bottom")
    assert not any(k and k.endswith(":Conversation-fade-end") for k in end)
    up = {**wheel, "dy": 12000}
    opened = launch("thread-start", [up, tap("loom-preview-threads", 4.6)], 6)
    assert not any(k and k.endswith(":Threads-fade-start") for k in opened)
    assert any(k and k.endswith(":Threads-fade-end") and v["rect"][3] == 18 for k, v in opened.items())
    assert "loom-fold-thread2" in opened
    assert portraits("thread-start")
    assert "Suggested change" in texts("thread-start") and {"+", "const limit = 40"} <= set(texts("thread-start"))

    def threads(tree):
        return {
            k for k, v in tree.items() if k and k.startswith("loom-fold-thread") and 100 < v["rect"][1] < 750
        }

    scrolled = launch("thread-down", [wheel], 6)
    assert any(k and k.endswith(":Threads-fade-start") and v["rect"][3] == 14 for k, v in scrolled.items())
    down = threads(scrolled)
    assert down and not threads(opened).intersection(down)
    again = threads(launch("thread-restored", [], 5))
    assert down.intersection(again), (down, again)
    assert threads(launch("thread-repeat", [], 5)) == again
    wide = launch("thread-files", [key("f", 3, cmd=True, alt=True)], 5)
    assert "loom-thread-files" in wide
    files = [k for k in wide if k and k.startswith("loom-thread-file-")]
    assert len(files) == 2
    jumped = launch("thread-jump", [tap(files[-1], 3)], 5)
    assert "loom-fold-thread24" in threads(jumped)
    assert portraits("thread-jump")
    repeated = launch(
        "thread-return", [tap(files[-1], 3), {**wheel, "t": 4, "dy": -2200}, tap(files[-1], 5.5)], 7
    )
    assert "loom-fold-thread24" in threads(repeated) and portraits("thread-return")
    first_file = launch("thread-first-file", [tap(files[0], 3)], 5)
    assert "loom-fold-thread2" in threads(first_file) and portraits("thread-first-file")
    hidden = launch("thread-hide", [tap("loom-thread-files", 3)], 5)
    assert files[-1] not in hidden
    assert files[-1] not in launch("thread-hidden", [], 5)
    assert files[-1] in launch("thread-show", [tap("loom-thread-files", 3)], 5)
