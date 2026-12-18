"""Review a long discussion in a native preview, restart and insert earlier comments."""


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
        [tap("loom-options", 1.6), tap("popup-item-prs", 2.2), tap("loom-pr-example/demo#17", 4)],
        6,
    )
    assert "loom-preview-conversation" in preview
    opened = launch("discussion", [tap("loom-preview-conversation", 3)], 5)

    def visible(tree):
        return {
            k for k, v in tree.items() if k and k.startswith("loom-comment-item") and 100 < v["rect"][1] < 750
        }

    first = visible(opened)
    assert first
    wheel = {"type": "scroll", "x": 995, "y": 490, "dy": -1230, "dur": 0.6, "t": 3}
    scrolled = visible(launch("down", [wheel], 6))
    assert scrolled and not first.intersection(scrolled), (first, scrolled)
    (out / "insert").touch()
    restored = visible(launch("restored", [], 5))
    assert len(scrolled.intersection(restored)) >= 5, (scrolled, restored)
    assert visible(launch("restored-again", [], 5)) == restored
    up = {**wheel, "dy": 4600}
    opened = launch("thread-start", [up, tap("loom-preview-threads", 4.6)], 6)
    assert "loom-fold-thread2" in opened

    def threads(tree):
        return {
            k for k, v in tree.items() if k and k.startswith("loom-fold-thread") and 100 < v["rect"][1] < 750
        }

    down = threads(launch("thread-down", [wheel], 6))
    assert down and not threads(opened).intersection(down)
    again = threads(launch("thread-restored", [], 5))
    assert down.intersection(again), (down, again)
    assert threads(launch("thread-repeat", [], 5)) == again
