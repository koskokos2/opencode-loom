"""Run the actual packaged Loom window in a disposable Desktop 2.6 profile."""
import argparse
import base64
import json
import os
from pathlib import Path
import secrets
import shlex
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from time import monotonic
from concurrent.futures import ThreadPoolExecutor
from threading import Event


ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / json.loads((ROOT / "package.json").read_text())["exports"]["./gui-experimental"]
parser = argparse.ArgumentParser()
parser.add_argument("app", type=Path)
parser.add_argument("checkout", type=Path)
parser.add_argument("--cli", type=Path, help="Also run live Git and session checks with this server executable")
parser.add_argument("--live-only", action="store_true", help="Skip fixture checks")
args = parser.parse_args()
if args.live_only and not args.cli:
    parser.error("--live-only needs --cli")
app = args.app.resolve()
fixture = args.checkout.resolve() / "packages/desktop/apps/desktop/assets/fixture.json"
out = Path(tempfile.mkdtemp(prefix="loom-desktop-")).resolve()
print("Captures:", out, flush=True)
password = secrets.token_hex(20)
env = dict(HOME=str(out), PATH=f"{out}{os.pathsep}/usr/bin:/bin", TMPDIR=str(out),
           XDG_DATA_HOME=str(out / "data"), XDG_CACHE_HOME=str(out / "cache"),
           XDG_STATE_HOME=str(out / "state"), XDG_CONFIG_HOME=str(out / "config"),
           OPENCODE_SERVER_PASSWORD=password, GIT_CONFIG_NOSYSTEM="1")


def tap(key, t):
    return {"type": "tap", "key": key, "t": t}


def key(name, t=.35, **mods):
    return {"type": "key", "name": name, "t": t, **mods}


def menu(item):
    return [tap("loom-options", .35), tap("popup-item-" + item, .85)]


def run(name, events=(), mode="vertical", width=1200, live=None):
    case = out / name
    case.mkdir()
    script = case / "events.json"
    script.write_text(json.dumps({"events": events}))
    tree = case / "tree.json"
    cmd = [app, "--plugin-dir", MANIFEST.parent, "--size", f"{width}x800", "--scale", "1",
           "--script", script, "--snap", case / "shot.png", "--tree", tree]
    if live:
        cmd += ["--live", "--server", live[0], "--session", live[1], "--realtime", "--at", "4"]
    else:
        scene = "new-navigation-busy" if mode == "sessions" else "session"
        cmd += ["--fixture", fixture, "--scene", scene, "--at", "2.6"]
    if mode == "sessions":
        cmd += ["--scheme", "light"]
    else:
        cmd += ["--tab-layout", mode]
    result = subprocess.run(cmd, env={**env, "RUNE_DIRS_ROOT": str(case / "rune")},
                            cwd=case, capture_output=True, text=True, timeout=30)
    (case / "desktop.log").write_text(result.stderr)
    if result.returncode or "plugin opencode-worktree-sidebar:" in result.stderr:
        raise RuntimeError(result.stderr[:1000])
    elements = json.loads(tree.read_text())["elements"]
    print(name, flush=True)
    return {e.get("key"): e for e in elements}


def check_layout():
    split = run("split")
    assert split["loom-rows"]["rect"][3] > 0 and split["sidebar-list"]["rect"][3] > 0
    for fit, layout in [("side", "vertical"), ("sessions", "sessions")]:
        full = run(fit, menu(fit), layout)
        assert full["loom-rows"]["rect"][3] > 450 and full["sidebar-list"]["rect"][3] == 0
        if layout == "sessions":
            assert full["loom-filter"]["rect"][1] < 80 and "sidebar-actions" not in full
            assert full["nav-sessions-actions"]["rect"][1] >= 800
    items = run("options", menu("sessions") + [tap("loom-options", 1.45)], "sessions")
    for action in ("new", "search", "automations", "settings"):
        assert "popup-item-" + action in items
    for action, expected in [("new", "Build"), ("search", "Projects"),
                             ("automations", "Automations"), ("settings", "Back to app")]:
        name = action + "-action"
        run(name, menu("sessions") + [tap("loom-options", 1.35), tap("popup-item-" + action, 1.9)], "sessions")
        elements = json.loads((out / name / "tree.json").read_text())["elements"]
        assert any(e.get("text") == expected and e["rect"][0] > 250 for e in elements)
    restored = run("native", menu("side") + [key("l", 1.35, cmd=True, alt=True)])
    assert "loom-show" in restored and restored["sidebar-list"]["rect"][3] > 400
    dock = run("right", [key("r", cmd=True, alt=True)], "horizontal")
    assert dock["loom-rows"]["rect"][0] > 800
    picker = run("picker", [key("e", cmd=True, shift=True)], width=680)
    assert "loom-popup-filter" in picker
    opened = run("search", [key("e", cmd=True, shift=True),
                            {"type": "type", "t": .7, "text": "upload", "every": .05},
                            key("Enter", 1.35)], width=680)
    assert "loom-popup-filter" not in opened and "Retry uploads" in opened["title"]["text"]
    filtered = run("filtered", menu("side") + [tap("loom-filter", 1.25),
                   {"type": "type", "t": 1.45, "text": "upload", "every": .05},
                   key("ArrowDown", 1.9), key("Enter", 2.15)])
    assert any("Retry uploads" in e.get("text", "") and e["rect"][0] > 250 for e in filtered.values())


def check_live(cli):
    repo = out / "checkout"
    repo.mkdir()
    config = out / "config/opencode"
    config.mkdir(parents=True, exist_ok=True)
    helper = [sys.executable, str(Path(__file__).resolve().with_name("services.py"))]
    mcp = {"type": "local", "command": [*helper, "mcp", str(out)]}
    (config / "opencode.json").write_text(json.dumps({"plugins": [str(ROOT)], "mcp": {"servers": {"linear": mcp}}}))
    (out / "gh").write_text('#!/bin/sh\nexec ' + shlex.join(helper) + ' gh "$@"\n')
    (out / "gh").chmod(0o700)

    def git(*argv):
        subprocess.run(["git", *argv], cwd=repo, env=env, check=True, capture_output=True)

    git("init", "-b", "main")
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "Initial")
    directories = [repo]
    for folder in ["refunds", "storefront", "notifications"]:
        directory = out / folder
        git("worktree", "add", "-b", "feat/" + folder, str(directory))
        (directory / "source.ts").write_text("export const value = true")
        directories.append(directory)
    with (out / "server.log").open("w") as log:
        proc = subprocess.Popen([cli, "serve", "--hostname", "127.0.0.1", "--port", "0"],
                                cwd=out, env=env, stdout=subprocess.PIPE, stderr=log, text=True)
        try:
            url = proc.stdout.readline().strip().split()[-1]
            assert url.startswith("http://127.0.0.1:")
            auth = base64.b64encode(("opencode:" + password).encode()).decode()

            def request(path, payload=None):
                req = urllib.request.Request(url.rstrip("/") + "/api/" + path,
                                             headers={"Content-Type": "application/json", "Authorization": "Basic " + auth},
                                             data=json.dumps(payload).encode() if payload is not None else None)
                try:
                    with urllib.request.urlopen(req, timeout=15) as response:
                        return json.load(response)
                except urllib.error.HTTPError as error:
                    raise RuntimeError(path, error.code, error.read(800)) from None

            for _ in range(50):
                if any(p["id"] == "opencode-worktree-sidebar" for p in request("plugin")["data"]):
                    break
                Event().wait(.1)
            else:
                raise RuntimeError("Loom server did not register")
            sprint = "rpc/opencode-worktree-sidebar/linearSprintPrs"
            first = request(sprint, {"input": {"directories": []}})["output"]
            assert first["status"] == "unavailable" and first.get("refreshing"), first
            start = monotonic()
            (out / "ready").touch()
            for _ in range(10):
                Event().wait(.3)
                result = request(sprint, {"input": {"directories": [], "poll": True}})["output"]
                if not result.get("refreshing"):
                    break
            assert result["tickets"] and result["tickets"][0]["prs"][0]["number"] == 17, result
            assert monotonic() - start < 10
            assert set((out / "calls").read_text().splitlines()) == {"get_user", "list_cycles", "list_issues", "get_issue"}
            print(f"Linear: {monotonic() - start:.2f}s after registration released")
            sessions = []
            for i in range(10):
                folder = directories[i % len(directories)]
                sessions.append(request("session", {"title": f"Review {folder.name} {i}",
                                                     "location": {"directory": str(folder)}})["data"])
            target = sessions[2]
            result = run("live", menu("side") + [tap("loom-session-" + target["id"], 2.6)],
                         live=(url, sessions[0]["id"]))
            assert any(e.get("text") == target["title"] and e["rect"][0] > 250 for e in result.values())
            tree = json.loads((out / "live/tree.json").read_text())
            assert not any("Could not refresh" in e.get("text", "") for e in tree["elements"])
            texts = [e.get("text") for e in tree["elements"] if "loom-rows" in e["path"]]
            assert "feat/storefront" in texts and "✱ 1" in texts, texts
            assert all(s["title"] in texts for s in sessions)
            # A write from another client must reach this window via the RPC
            # event stream, even when the changed worktree isn't active.
            def change_other_folder():
                Event().wait(1.8)
                directory = directories[1]
                (directory / "extra.txt").write_text("new")
                response = request("rpc/opencode-worktree-sidebar/gitStage", {"input": {
                    "directory": str(directory), "paths": ["extra.txt"]}})
                assert response["output"]["ok"], response

            with ThreadPoolExecutor(max_workers=1) as executor:
                write = executor.submit(change_other_folder)
                run("event", menu("side"), live=(url, sessions[0]["id"]))
                write.result()
            tree = json.loads((out / "event/tree.json").read_text())
            assert any(e.get("text") == "✱ 2" and "loom-rows" in e["path"] for e in tree["elements"])
            run("draft", menu("side") + [tap("loom-add-" + str(directories[2]), 2.4)],
                live=(url, sessions[0]["id"]))
            tree = json.loads((out / "draft/tree.json").read_text())
            assert any(e.get("text") == "feat/storefront" and e["rect"][0] > 250 for e in tree["elements"])
        finally:
            proc.terminate()
            proc.wait(timeout=10)


if not args.live_only:
    check_layout()
if args.cli:
    check_live(args.cli.resolve())
