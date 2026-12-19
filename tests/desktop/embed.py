"""Start an actual isolated macOS window. No mock browser or forced live browser flags."""

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

SOAK = os.getenv("LOOM_EMBED_SOAK") == "1"


def prepare_embed(out, gui, repo):
    assert sys.platform == "darwin" and gui.resolve().is_relative_to(out)
    root = Path(__file__).parent
    subprocess.run(
        ["bun", root.parents[1] / "scripts/build-changes.mjs", gui / "generated/changes-page.js"], check=True
    )
    (gui / "probe-directory.js").write_text("module.exports=" + json.dumps(str(repo)))
    (gui / "probe-cycles.js").write_text(f"module.exports={40 if SOAK else 5}")
    shutil.copy2(root / "embed-probe.js", gui)
    init = gui / "init.js"
    init.write_text(
        init.read_text().replace(
            "  installChanges(ctx, data, tree, panels)", '  require("./embed-probe")(ctx, panels)'
        )
    )
    (repo / "a-<sample>.txt").write_text("🌲 safe <em>plain text</em>\n" * 150)
    for index in range(12):
        (repo / f"sample-{index}-世界.txt").write_text(
            (f'{index}: 🌲 review "example" <file> ' + "x" * 88 + "\n") * 3300
        )


def memory(pid):
    rows = [
        line.split(None, 3)
        for line in subprocess.check_output(["ps", "-axo", "pid=,ppid=,rss=,comm="], text=True).splitlines()
    ]
    children = {str(pid)}
    for _ in range(6):
        children.update(row[0] for row in rows if row[1] in children)
    return [(Path(name).name, int(size) // 1024) for process, _, size, name in rows if process in children]


def check_embed(out, app, env, url, repo, request, launch, tap, run, key):
    assert "plugin-trust-cap-embeds" in launch("embed-trust")
    trust = json.loads((out / "embed-trust/tree.json").read_text())["elements"]
    assert any(item.get("text") == "Package" for item in trust)
    accepted = launch("embed-accept", [tap("plugin-trust-enable", 1.5)])
    assert "plugin-trust-enable" not in accepted
    session = request("session", {"title": "Check Changes transport", "location": {"directory": str(repo)}})[
        "data"
    ]
    assert url.startswith("http://127.0.0.1:") and repo.resolve().is_relative_to(out)
    profile = out / "isolated-profile"
    with (out / "window.log").open("w") as logs:
        child = subprocess.Popen(
            [app, "--server", url, "--session", session["id"]],
            cwd=out,
            env={**env, "RUNE_DIRS_ROOT": str(profile)},
            stdout=logs,
            stderr=logs,
        )
        try:
            elapsed = 0
            for interval in [20] * 9 if SOAK else [32, 13]:
                try:
                    child.wait(timeout=interval)
                except subprocess.TimeoutExpired:
                    elapsed += interval
                    print(f"RSS MiB at {elapsed}s:", memory(child.pid), flush=True)
                else:
                    raise RuntimeError("Desktop exited during the embed check")
        finally:
            if child.poll() is None:
                child.terminate()
                child.wait(timeout=10)
    title = request("session/" + session["id"])["data"]["title"]
    print("Chromium:", title, flush=True)
    assert title.startswith("Verified · ")
    # Now drive input separately. Desktop mocks its browser offscreen by
    # default; only the scripted capture uses the live-browser override.
    session = request("session", {"title": "Check Changes input", "location": {"directory": str(repo)}})[
        "data"
    ]
    events = [
        {"type": "tap", "x": 1040, "y": 405, "t": 4.5},
        {"type": "scroll", "x": 1040, "y": 405, "dy": -680, "t": 5, "dur": 0.6},
        key("ArrowDown", 6.25),
    ]
    env["OPENCODE_BROWSER_LIVE_TEST"] = "1"
    try:
        run("browser-input", events, live=(url, session["id"]), at=8)
        title = request("session/" + session["id"])["data"]["title"]
        print("Input:", title, flush=True)
        assert title.startswith("Input verified")
        reload_session = request(
            "session", {"title": "Check Changes reload", "location": {"directory": str(repo)}}
        )["data"]
        retry = [tap("loom-retry-embed", t) for t in (12, 24, 36)]
        try:
            rows = run("browser-reload", retry, live=(url, reload_session["id"]), at=42)
        finally:
            result = request("session/" + reload_session["id"])["data"]["title"]
            print("Reload:", result, flush=True)
        assert "loom-retry-embed" not in rows
        assert len([k for k in rows if k and k.startswith("plugin-embed-")]) == 1
        assert result.startswith("Recovered after three reloads")
    finally:
        del env["OPENCODE_BROWSER_LIVE_TEST"]
