"""Check the native Desktop capture and record timings without project or session data."""

import json
import re


def check_spacing(name, elements):
    # Compare controls within the same layout row. Nested buttons and
    # overlaid hover glyphs intentionally share their parent's coordinates.
    siblings = {}
    for node in elements:
        key = node.get("key", "")
        if not key.startswith("loom-") or node.get("role") not in ("button", "tab", "textbox", "switch"):
            continue
        if node.get("inert") or not node.get("opacity", 1) or not node.get("layerOpacity", 1):
            continue
        x, y, w, h = node["rect"]
        if not w or not h:
            continue
        parent = node["path"].rpartition("/")[0]
        row = siblings.setdefault(parent, [])
        for other, left, top, right, bottom in row:
            if key == other:
                continue
            dx = min(right, x + w) - max(left, x)
            dy = min(bottom, y + h) - max(top, y)
            assert dx <= 1 or dy <= 1, f"{name}: {key} overlaps {other} by {dx} × {dy}"
            # Native small buttons are four points shorter than fields.
            # Compare centers for adjacent controls sharing a single line.
            if 20 <= h <= 36 and 20 <= bottom - top <= 36 and dy >= min(h, bottom - top) - 1:
                offset = abs(y + h / 2 - (top + bottom) / 2)
                assert offset <= 1, f"{name}: {key} and {other} centers differ by {offset} points"
        row.append((key, x, y, x + w, y + h))


def check_capture(case, tree, log):
    check_spacing(case.name, tree["elements"])
    with (case / "shot.png").open("rb") as image:
        assert image.read(8) == b"\x89PNG\r\n\x1a\n"
    pending = [tree["accessibility"]]
    actions = 0
    while pending:
        node = pending.pop()
        pending.extend(node.get("children", []))
        key = node.get("key", "")
        if key == "loom-pr-split":
            assert "Shift" in node.get("name", ""), "Missing PR divider instructions"
        if not key.startswith("loom-"):
            continue
        if node["role"] in ("button", "switch", "text-input", "combo-box"):
            assert node.get("name", "").strip(), f"{case.name}: unnamed {node['role']}"
            actions += 1
    metrics = {"namedControls": actions}
    for key, pattern in [
        ("firstFrameMs", r"first frame ([\d.]+) ms"),
        ("frameCpuMs", r"frame cpu mean [\d.]+ ms p50 ([\d.]+) p95 ([\d.]+)"),
        ("animatedCpuMs", r"animating frames \d+ \(cpu p50 ([\d.]+) p95 ([\d.]+)"),
        ("idleCpuMs", r"forced cpu p50 ([\d.]+) p95 ([\d.]+)"),
    ]:
        match = re.search(pattern, log)
        if match:
            values = [float(n) for n in match.groups()]
            metrics[key] = values[0] if len(values) == 1 else dict(zip(("p50", "p95"), values, strict=True))
    (case / "metrics.json").write_text(json.dumps(metrics, indent=2) + "\n")
