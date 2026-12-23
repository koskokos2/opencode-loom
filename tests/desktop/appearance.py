"""Measure the shared tree and inspect actual painted controls on macOS."""

import json
import struct
import subprocess
from pathlib import Path

from sidebar import elements, instrument_changes, seeded


def contrast(case, rect):
    # Rune retains hidden controls in tree.json. Sample the glyph itself; a
    # uniform hover fill alone must never count as revealing the control.
    bitmap = case / "controls.bmp"
    subprocess.run(
        ["sips", "-s", "format", "bmp", case / "shot.png", "--out", bitmap],
        check=True,
        capture_output=True,
    )
    data = bitmap.read_bytes()
    bitmap.unlink()
    start = struct.unpack_from("<I", data, 10)[0]
    width, height, _, bits = struct.unpack_from("<iiHH", data, 18)
    assert bits in (24, 32)
    stride = ((width * bits + 31) // 32) * 4
    x, y, w, h = map(round, rect)
    levels = []
    for row in range(y, y + h):
        offset = start + (row if height < 0 else height - 1 - row) * stride
        levels.extend(data[offset + x * (bits // 8) : offset + (x + w) * (bits // 8) : bits // 8])
    return max(levels) - min(levels)


def check_picker_frame(rows, width=1200, height=800):
    # Desktop 2.5 fit dialog, with Loom's .wts-dialog height.
    frame = rows["plugin-dialog-opencode-worktree-sidebar.switcher"]
    w, h = min(width - 32, 480), min(round(height * 0.7), 640)
    x, y = (width - w) / 2, (height - h) / 2
    assert frame["rect"] == [x, y, w, h] and frame["radius"] == 12, frame["rect"]
    assert rows["loom-all"]["rect"][:2] == [x + 6, y + 12]
    assert rows["loom-picker-close"]["rect"] == [x + w - 38, y + 14, 24, 24]
    if "loom-shortcuts" in rows:
        left, top, span, size = rows["loom-shortcuts"]["rect"]
        assert left == x + 6 and span == w - 12 and top + size == y + h - 8
        if w == 480:
            assert size == 31


def check_scroll_fades(out, run, key):
    # The current session opens in the middle of the short viewport.
    for popup in (False, True):
        prefix = "loom-popup-rows" if popup else "loom-rows"
        start = [key("e", cmd=True, shift=True)] if popup else []
        for name, delta, top, bottom in [
            ("first", 1600, False, True),
            ("middle", 0, True, True),
            ("last", -1600, True, False),
        ]:
            wheel = {"type": "scroll", "t": 1, "x": 520 if popup else 105, "y": 364, "dy": delta, "dur": 0.5}
            rows = run(
                prefix + "-" + name,
                start + ([wheel] if delta else []),
                "sessions",
                height=540,
                scheme="light" if popup else "dark",
            )
            x, y, w, h = rows[prefix]["rect"]
            assert (prefix + "-fade-start" in rows) == top
            assert (prefix + "-fade-end" in rows) == bottom
            if top:
                assert rows[prefix + "-fade-start"]["rect"] == [x, y, w, 20]
            if bottom:
                assert rows[prefix + "-fade-end"]["rect"] == [x, y + h - 32, w, 32]
            if name == "middle" and not popup:
                # Exercise a real pointer hit in the gradient, without targeting a key.
                point = {"x": x + 90, "y": y + h - 15}
                hover = {"type": "move", "t": 0.8, **point}
                moved = run("fade-hover", [hover], "sessions", height=540, scheme="dark")
                button = next(
                    v["rect"]
                    for k, v in moved.items()
                    if k and k.startswith("loom-archive-") and y + h - 32 < v["rect"][1] < y + h
                )
                assert contrast(out / "fade-hover", button) > 30
                click = {"type": "secondary-click", "t": 1.3, **point}
                menu = run("fade-menu", [hover, click], "sessions", height=540, scheme="dark")
                assert "popup-item-changes" in menu


def check_appearance(out, run, tap, key, fixture):
    check_scroll_fades(out, run, key)
    root = Path(__file__).resolve().parents[2]
    # Hold the native startup state in a disposable plugin. Real Chromium
    # startup timing varies too much to capture this frame reliably.
    plugin = seeded(out, root / "gui", "startup", {})
    embed = plugin / "changes-embed.js"
    embed.write_text(embed.read_text().replace("else if (!starting) void start()", ""))
    instrument_changes(plugin, '  task.delay(.7,()=>ctx.services.Layout.OpenPanel("changes"))')
    expand = tap("loom-full-width-side", 1.6)
    for case, events in [
        ("startup", []),
        ("startup-full", [expand]),
        ("startup-rtl", [expand]),
        ("startup-zoom", [expand, key("-", 2, cmd=True), key("-", 2.4, cmd=True)]),
    ]:
        panel = run(case, events, "sessions", plugin=plugin, language="ar" if case == "startup-rtl" else None)
        left, top, width, _ = panel["loom-changes-start"]["rect"]
        y = panel["loom-changes-start-text"]["rect"][1]
        rects = [panel[name]["rect"] for name in ("loom-changes-start-spinner", "loom-changes-start-text")]
        x, end = min(r[0] for r in rects), max(r[0] + r[2] for r in rects)
        assert abs(y - top - 36) < 0.1 and x - left >= 20 and abs((x + end) / 2 - left - width / 2) <= 1
        if events:
            # Offscreen captures omit the macOS window controls. Keep their
            # entire corner clear and the title centered over the content.
            tx, ty, tw, th = panel["loom-expanded-title"]["rect"]
            bx, by, _, bh = panel["loom-collapse"]["rect"]
            assert tx >= 100 and tx + tw < bx and abs(tx + tw / 2 - left - width / 2) <= 1
            assert abs(ty + th / 2 - by - bh / 2) <= 1 and abs(by + bh - top) < 0.1
    icons = root / "gui/icons"
    assert len(list(icons.glob("*.svg"))) <= 64
    for name in (
        "changes",
        "collapse-h",
        "expand-h",
        "filter",
        "folder-open",
        "keyboard",
        "open-in",
        "pr",
        "pr-closed",
        "pr-merged",
        "sort-newest",
        "sort-oldest",
        "sort-priority",
        "text-search",
        "threads",
    ):
        assert (icons / f"loom-{name}.svg").read_bytes() == (root / f"src/icons/{name}.svg").read_bytes(), (
            name
        )
    # Keep the icon samples clear of text; long labels can now use that space.
    sample = json.loads(fixture.read_text())
    for session in sample["sessions"]:
        session["title"] = session["title"][:12]
    source = out / "appearance.json"
    source.write_text(json.dumps(sample))
    for theme in ("light", "dark"):
        name = "appearance-" + theme
        rows = run(name, [], "sessions", scheme=theme, source=source)
        for prefix, control, height in [("dir", "add", 30), ("session", "archive", 26)]:
            target = next(k for k in rows if k and k.startswith("loom-" + prefix + "-"))
            button = target.replace("loom-" + prefix + "-", "loom-" + control + "-")
            x, y, w, h = rows[target]["rect"]
            rect = rows[button]["rect"]
            assert h == height and rect == [x + w - 22, y + (h - 14) / 2, 14, 14]
            assert contrast(out / name, rect) < 10
            assert rows["loom-filter"]["rect"][0] == x + 8
            if prefix == "dir":
                assert contrast(out / name, [x + 8, y + (h - 14) / 2, 14, 14]) > 30
            hover = name + "-" + control
            event = {"type": "move", "t": 0.6, "key": target}
            moved = run(hover, [event], "sessions", scheme=theme, source=source)
            assert moved[button]["rect"] == rect and contrast(out / hover, rect) > 30
            # As the button appears, its edge must match the row beside it.
            for at in (0.6, 0.65, 0.7):
                frame = f"{hover}-{at}"
                run(frame, [event], "sessions", scheme=theme, source=source, fixture_at=at)
                assert contrast(out / frame, [rect[0] - 2, rect[1] + 6, 3, 1]) < 3
            away = hover + "-away"
            run(
                away,
                [event, {"type": "move", "t": 1.1, "key": "loom-filter"}],
                "sessions",
                scheme=theme,
                source=source,
            )
            for case, space in [(name, 0), (hover, 20), (away, 0)]:
                title = next(
                    e
                    for e in elements(out, case)
                    if e.get("text") == rows[target]["label"] and "loom-rows" in e["path"]
                )
                left, _, width, _ = title["rect"]
                assert left == x + 28 and left + width == x + w - 8 - space, (case, title)
    empty = [tap("loom-filter", 0.6), {"type": "type", "text": "no-title-match", "t": 0.9, "every": 0.02}]
    nothing = run("appearance-empty", empty, "sessions")
    assert nothing["loom-empty-history"]["label"] == "Search history"
    history = run("appearance-empty-history", empty + [tap("loom-empty-history", 1.7)], "sessions")
    assert "loom-history-filter" in history
    assert any(
        e.get("text") == "no-title-match" and "loom-history-filter" in e["path"]
        for e in elements(out, "appearance-empty-history")
    )
    start = [key("e", cmd=True, shift=True)]
    picker = run("appearance-picker", start, "sessions")
    assert "loom-rows-fade-start" not in picker and "loom-rows-fade-end" not in picker
    assert "loom-popup-rows-fade-end" in picker
    check_picker_frame(picker)
    check_picker_frame(run("picker-top-tabs", start, "horizontal", height=900), height=900)
    resized = run(
        "picker-resize",
        start
        + [
            {"type": "type", "text": "retry", "t": 0.85},
            {"type": "resize", "dh": -240, "dw": -500, "dur": 0.45, "t": 1.25},
        ],
        "sessions",
    )
    check_picker_frame(resized, width=700, height=560)
    assert resized["input"]["focused"] and resized["input"]["text"] == "retry"
    assert picker["loom-picker-search"]["rect"] == [366, 168, 468, 28]
    assert picker["loom-popup-tree"]["rect"][:3] == [366, 204, 468]
    for tab, height in [("active", 540), ("messages", 1100), ("prs", 800)]:
        result = run("picker-size-" + tab, start + [tap("loom-popup-" + tab, 0.9)], "sessions", height=height)
        check_picker_frame(result, height=height)
    assert picker["loom-all"]["rect"][3] == 28 and picker["loom-inbox-count"]["rect"][3] == 16
    assert picker["loom-all"]["rect"][0] == picker["loom-popup-filter"]["rect"][0]
    assert picker["loom-history-toggle"]["rect"][1] > picker["loom-tabs"]["rect"][1]
    assert "loom-popup-actions" not in picker
    x, _, width, _ = picker["loom-picker-search"]["rect"]
    assert picker["loom-history-toggle"]["rect"][0] == x + width - 24
    caps = {e.get("text") for e in elements(out, "appearance-picker") if "loom-shortcuts" in e["path"]}
    assert {"⇥", "↑", "↓", "⏎", "⌘"} <= caps
    assert (
        picker["loom-keyboard"]["rect"][0]
        < picker["loom-tabs"]["rect"][0]
        < picker["loom-picker-close"]["rect"][0]
    )
    hidden = start + [tap("loom-keyboard", 0.9)]
    no_hints = run("appearance-hints", hidden, "sessions")
    check_picker_frame(no_hints)
    assert "loom-hide-hints" not in no_hints
    assert no_hints["loom-popup-tree"]["rect"][3] > picker["loom-popup-tree"]["rect"][3]
    assert "loom-tabs" not in run("appearance-close", hidden + [tap("loom-picker-close", 1.4)], "sessions")
    narrow = run("appearance-prs", start + [tap("loom-popup-prs", 0.9)], "sessions", width=400)
    check_picker_frame(narrow, width=400)
    assert narrow["loom-tabs"]["rect"][1] == narrow["loom-picker-close"]["rect"][1]
    assert narrow["loom-panel-open"]["rect"][1] == narrow["loom-popup-refresh"]["rect"][1]
    assert narrow["loom-panel-open"]["rect"][1] > narrow["loom-popup-pr-search"]["rect"][1]
    left, top, width, _ = narrow["loom-empty-results"]["rect"]
    x, y, w, _ = narrow["loom-empty-label"]["rect"]
    assert x - left == 24 and width - w == 48 and y - top == 48
    new = start + [tap("loom-popup-new", 0.9)]
    filtered_new = new + [
        {"type": "type", "text": "harbor", "every": 0.025, "t": 1.2},
        tap("loom-popup-active", 1.6),
        {"type": "type", "text": "cache", "every": 0.025, "t": 1.9},
        tap("loom-popup-new", 2.3),
    ]
    carried = run("new-tab-return", filtered_new, "sessions")
    assert [v["label"] for k, v in carried.items() if k and k.startswith("choice-") and v.get("label")] == [
        "harbor"
    ]
    run("inbox-tab-return", filtered_new + [tap("loom-popup-active", 2.75)], "sessions")
    assert any(
        e.get("text") == "cache" and "loom-choice-filter" in e["path"]
        for e in elements(out, "inbox-tab-return")
    )
    reopened = run(
        "new-tab-reopen",
        filtered_new + [tap("loom-picker-close", 2.7), key("e", 3.1, cmd=True, shift=True)],
        "sessions",
    )
    assert len([k for k in reopened if k and k.startswith("choice-")]) > 1
    choices = run("appearance-new", new, "sessions", scheme="dark")
    check_picker_frame(choices)
    folders = [v for k, v in choices.items() if k and k.startswith("choice-") and v.get("label")]
    assert folders[0]["label"] == "lumen" and folders[0]["itemSelected"]
    assert folders[1]["label"] == "harbor"
    folder_menu = run("appearance-new-menu", new + [key(".", 1.4, cmd=True)], "sessions")
    assert folder_menu["popup-menu"]["rect"][2] == 160
    assert "popup-item-new" not in folder_menu and "popup-item-group" in folder_menu
    assert "popup-item-changes" in folder_menu and "popup-item-more" not in folder_menu
    activity = next(
        v
        for k, v in choices.items()
        if k and k.startswith("loom-folder-activity-") and v["text"].startswith("2 · ")
    )
    folder = activity["key"].removeprefix("loom-folder-activity-")
    plus = "loom-new-plus-" + folder
    row = "choice-" + folder
    over = run(
        "appearance-new-hover",
        new + [{"type": "move", "t": 1.4, "key": row}],
        "sessions",
        scheme="dark",
        fixture_at=1.6,
    )
    assert over[row]["rect"] == choices[row]["rect"] and over[row]["rect"][3] == 30
    # The left part of the count disappears, with + drawn in its right end.
    x, y, _, h = activity["rect"]
    assert contrast(out / "appearance-new", [x, y, 12, h]) > 30
    assert contrast(out / "appearance-new-hover", [x, y, 12, h]) < 10
    assert contrast(out / "appearance-new-hover", over[plus]["rect"]) > 30
    plugin = seeded(out, root / "gui", "short-list", {"perFolder": {"count": 2}})
    sample["requests"][0]["sessionID"] = next(
        session["id"] for session in sample["sessions"] if session["title"].startswith("Cache the")
    )
    waiting = out / "hidden-request.json"
    waiting.write_text(json.dumps(sample))

    def page(case, events):
        return run(case, events, "sessions", plugin=plugin, source=waiting)

    short = page("appearance-short", [])
    more = next(
        k for k, v in short.items() if k and k.startswith("loom-extend-") and v["label"] == "Show more"
    )
    fewer = more.replace("loom-extend-", "loom-reduce-")
    marker = more.replace("loom-extend-", "loom-hidden-status-")
    assert short[marker]["rect"][2:] == [12, 12]
    expand = [tap(more, 0.7)]
    partial = page("appearance-partial", expand)
    listed = [sum(bool(k and k.startswith("loom-session-")) for k in rows) for rows in (short, partial)]
    assert listed[1] > listed[0]
    assert marker not in partial
    assert partial[more]["label"] == "Show more" and partial[fewer]["label"] == "Show less"
    reset = page("appearance-reduce", expand + [tap(fewer, 1.3)])
    assert marker in reset
    assert reset[more]["label"] == short[more]["label"] and fewer not in reset
