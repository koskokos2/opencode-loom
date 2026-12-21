"""Live resize, keyboard recovery and scrolling in Desktop's offscreen window."""

import json

from sidebar import elements, seeded, titles


def check_boundaries(run, key):
    original = run("disabled", plugin=False)
    assert "loom-rows" not in original and original["sidebar-list"]["rect"][3] > 400
    assert "loom-rows" not in run("narrow", width=767)
    assert "loom-rows" in run("boundary", width=768)
    for width in (899, 900, 930):
        dock = run("right-" + str(width), [key("r", cmd=True, alt=True)], "horizontal", width)
        assert ("loom-rows" in dock) == (width >= 900)
        if width >= 900:
            assert dock["loom-rows"]["rect"][0] == width - 280
    short = run("short", height=370)
    assert short["sidebar-list"]["rect"][3] > 0


def resize(t, dh, dw=0, dur=0.4):
    return {"type": "resize", "t": t, "dur": dur, "dh": dh, "dw": dw}


def assert_fit(rows):
    height = rows["sidebar"]["rect"][3]
    assert rows["sidebar-list"]["rect"][3] == 0
    assert height <= rows["nav-sessions-actions"]["rect"][1] <= height + 2
    _, top, _, size = rows["loom-rows"]["rect"]
    assert abs(top + size - height) <= 1


def check_recovery(out, run, key, gui):
    def controls(node):
        yield node
        for child in node.get("children", []):
            yield from controls(child)

    def accessible(name):
        root = json.loads((out / name / "tree.json").read_text())["accessibility"]
        return {node.get("key"): node for node in controls(root)}

    fitted = accessible("first")
    assert fitted["loom-filter-options"]["name"] == "Filter sessions and folders"
    if "nav-search" in fitted:
        print("Displaced Search sessions remains in accessibility tree:", fitted["nav-search"]["bounds"])
    unknown = seeded(out, gui, "no-height", {"sidebar-layout": "sessions"})
    layout = unknown / "layout.js"
    original = layout.read_text()
    assert "bounds.height" in original
    layout.write_text(original.replace("bounds.height", "undefined"))
    fallback = run("no-height", mode="sessions", plugin=unknown)
    assert "loom-filter" not in fallback and "loom-prev" not in fallback
    assert 0 < accessible("no-height")["nav-search"]["bounds"][1] < 800
    shortcut = run("no-height-search", [key("s", 0.7, cmd=True, alt=True)], "sessions", plugin=unknown)
    assert "switcher-input" in shortcut


def check_geometry(out, run, tap, key, gui, fixture, menu):
    fitted = seeded(out, gui, "fit", {"sidebar-layout": "sessions"})

    def render(name, events=(), **options):
        return run(name, events, "sessions", plugin=fitted, **options)

    first = render("first", fixture_at=0)
    assert_fit(first)
    assert first["loom-filter"]["rect"][1] < 80
    check_recovery(out, run, key, gui)
    rtl = render("rtl", language="ar")
    assert_fit(rtl)
    assert rtl["loom-filter"]["rect"][0] > rtl["loom-filter-options"]["rect"][0] > 900
    for name, keys, height in [("zoom-in", "==", 640), ("zoom-out", "--", 1000), ("zoom-reset", "==0", 800)]:
        zoom = [key(k, 0.4 + i * 0.35, cmd=True) for i, k in enumerate(keys)]
        search = [key("s", 1.6, cmd=True, alt=True), {"type": "type", "text": "retry", "t": 1.95}]
        rows = render(name, zoom + search, fixture_at=3)
        assert_fit(rows)
        assert abs(rows["sidebar"]["rect"][3] - height) < 1
        assert any(e["focused"] and "loom-filter/" in e["path"] for e in elements(out, name))
        assert len(titles(rows)) == 1 and "Retry uploads" in titles(rows)[0]
    for scheme, width, language in [("light", 960, None), ("dark", 960, None), ("dark", 1280, "ar")]:
        name = f"{scheme}-{width}"
        rows = render(name, scheme=scheme, width=width, language=language, scale=2)
        assert_fit(rows)
        png = (out / name / "shot.png").read_bytes()
        assert int.from_bytes(png[16:20], "big") == width * 2
        sidebar, _, size, _ = rows["sidebar"]["rect"]
        controls = ["loom-filter", "loom-filter-options"]
        edge = sidebar
        for target in reversed(controls) if language else controls:
            left, _, w, h = rows[target]["rect"]
            assert edge <= left and w > 0 and h > 0, (name, target, rows[target]["rect"])
            edge = left + w
        assert edge <= sidebar + size
        assert "loom-options" not in rows
    for name, dx in [("minimum", -120), ("wide", 165)]:
        drag = {"type": "drag", "x": 244, "y": 411, "dx": dx, "dy": 0, "dur": 0.5, "t": 0.5}
        rows = render(name, [drag])
        assert_fit(rows)
        x, _, w, _ = rows["loom-rows"]["rect"]
        assert w < 130 if dx < 0 else w > 375
        for target in ("loom-filter", "loom-filter-options"):
            left, _, width, _ = rows[target]["rect"]
            assert x <= left < left + width <= x + w

    # Start with a visible native target. Without the recovery, Enter after
    # growing the window launched Search sessions under the fitted sidebar.
    small = [resize(0.4, -455)] + [key("Tab", 1 + i * 0.08) for i in range(3)]
    short = render("short-native", small)
    assert short["nav-search"]["focused"] and "loom-filter" not in short
    restored = small + [resize(1.75, 455)]
    back = render("refit", restored, fixture_at=3.4)
    assert_fit(back)
    assert back["loom-filter-options"]["focused"]
    opened = render("refit-enter", restored + [key("Enter", 2.45)])
    assert "loom-filter-idle" in opened and "switcher-input" not in opened
    composer = render("resize-composer", [tap("prompt", 0.3), resize(0.6, -455), resize(1.55, 455)])
    assert composer["prompt"]["focused"]
    query = [tap("loom-filter", 0.3), {"type": "type", "text": "retry", "t": 0.45}]
    for name, dw, dh in [("height", 0, -455), ("width", -540, 0)]:
        rows = render("resize-" + name, query + [resize(0.8, dh, dw), resize(1.6, -dh, -dw)], fixture_at=3.4)
        assert_fit(rows)
        assert len(titles(rows)) == 1 and "Retry uploads" in titles(rows)[0]

    # The scene raises Desktop's actual peek over the session. A move to
    # the window edge alone doesn't trigger it in the offscreen harness.
    side = seeded(out, gui, "side", {"sidebar-layout": "side"})
    peek = {"scene": "scroll-sidebar-peek", "plugin": side}
    search = [key("s", 0.6, cmd=True, alt=True), {"type": "type", "text": "retry", "t": 0.95}]
    overlay = run("peek", search, **peek)
    assert overlay["sidebar"]["rect"][2] < 10 and overlay["loom-filter"]["rect"][0] > 0
    assert len(titles(overlay)) == 1 and "Retry uploads" in titles(overlay)[0]
    assert (
        "Retry uploads" in run("peek-enter", search + [key("Enter", 1.35)], **peek)["title-button"]["label"]
    )
    docked = run("peek-dock", search + [tap("sidebar-toggle", 1.35)], **peek)
    assert docked["sidebar"]["rect"][2] > 200 and titles(docked) == titles(overlay)
    check_large(out, run, tap, fixture, render, menu)


def check_large(out, run, tap, fixture, render, menu):
    data = json.loads(fixture.read_text())
    sample = data["sessions"][0]
    for i in range(5000):
        data["sessions"].append(
            {
                **sample,
                "id": "ses_" + str(i).zfill(24),
                "title": f"Review batch {i}",
                "location": {"directory": f"/demo/project-{i // 50}"},
                "time": {k: v - i * 1000 for k, v in sample["time"].items()},
            }
        )
    large = out / "large.json"
    large.write_text(json.dumps(data))
    scroll = {"type": "scroll", "t": 1.15, "x": 125, "y": 441, "dy": -5300, "dur": 1}
    scrolled = run("large-scroll", menu("side") + [scroll], source=large)
    assert "loom-rows-fade-start" in scrolled and "loom-rows-fade-end" in scrolled
    assert 0 < len(titles(scrolled)) < 100 and any("Review batch" in title for title in titles(scrolled))
    results = run(
        "large-filter",
        menu("side")
        + [tap("loom-filter", 1.15), {"type": "type", "t": 1.34, "text": "batch 4999", "every": 0.05}],
        source=large,
    )
    assert titles(results) == ["Review batch 4999"]
    assert "loom-rows-fade-start" not in results and "loom-rows-fade-end" not in results

    def anchor(rows):
        assert_fit(rows)
        top = rows["loom-rows"]["rect"][1]
        return min(
            (row["rect"][1] - top, k)
            for k, row in rows.items()
            if k and k.startswith("loom-session-") and row["rect"][1] >= top
        )

    start = [{**scroll, "t": 0.45, "dur": 0.4}]
    before = render("anchor", start, source=large)
    first = anchor(before)[1]
    hover = [{"type": "move", "key": first, "t": 1.25}, {"type": "move", "key": "loom-filter", "t": 1.8}]
    left = render("anchor-hover", start + hover, source=large, fixture_at=2.8)
    assert anchor(left) == anchor(before)
    after = render(
        "anchor-resize",
        start + [resize(1.1, -128, dur=0.5), resize(1.9, 128, dur=0.5)],
        source=large,
        fixture_at=2.8,
    )
    assert any("Review batch" in title for title in titles(before))
    assert anchor(before) == anchor(after)
