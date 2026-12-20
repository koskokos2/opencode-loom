"""Check the native Desktop capture and record timings without project or session data."""

import json
import re


def check_capture(case, tree, log):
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
