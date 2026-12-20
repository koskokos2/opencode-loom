"""Measure the shared tree and inspect actual painted controls on macOS."""

import struct
import subprocess
from pathlib import Path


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


def check_appearance(out, run, tap, key):
    root = Path(__file__).resolve().parents[2]
    icons = root / "gui/icons"
    assert len(list(icons.glob("*.svg"))) <= 64
    for name in (
        "changes",
        "collapse-h",
        "expand-h",
        "filter",
        "folder-open",
        "keyboard",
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
    for theme in ("light", "dark"):
        name = "appearance-" + theme
        rows = run(name, [], "sessions", scheme=theme)
        for prefix, control, height in [("dir", "add", 30), ("session", "archive", 26)]:
            target = next(k for k in rows if k and k.startswith("loom-" + prefix + "-"))
            button = target.replace("loom-" + prefix + "-", "loom-" + control + "-")
            x, y, w, h = rows[target]["rect"]
            rect = rows[button]["rect"]
            assert h == height and rect == [x + w - 22, y + (h - 14) / 2, 14, 14]
            assert contrast(out / name, rect) < 10
            assert rows["loom-filter"]["rect"][0] == x + 8
            if prefix == "dir":
                handle = target.replace("loom-dir-", "loom-tree-folders-drag-")
                assert rows[handle]["rect"] == [x + 8, y + (h - 14) / 2, 14, 14]
                assert contrast(out / name, rows[handle]["rect"]) > 30
            hover = name + "-" + control
            moved = run(hover, [{"type": "move", "t": 0.6, "key": target}], "sessions", scheme=theme)
            assert moved[button]["rect"] == rect and contrast(out / hover, rect) > 30
    start = [key("e", cmd=True, shift=True)]
    picker = run("appearance-picker", start, "sessions")
    assert (
        picker["loom-keyboard"]["rect"][0]
        < picker["loom-tabs"]["rect"][0]
        < picker["loom-picker-close"]["rect"][0]
    )
    hidden = start + [tap("loom-keyboard", 0.9)]
    assert "loom-hide-hints" not in run("appearance-hints", hidden, "sessions")
    assert "loom-tabs" not in run("appearance-close", hidden + [tap("loom-picker-close", 1.4)], "sessions")
