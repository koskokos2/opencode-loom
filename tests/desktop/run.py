"""Run the actual packaged Loom window in a disposable Desktop 2.6 profile."""

import argparse
import base64
import json
import os
import secrets
import shlex
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from time import monotonic

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / json.loads((ROOT / "package.json").read_text())["exports"]["./gui-experimental"]
parser = argparse.ArgumentParser()
parser.add_argument("app", type=Path)
parser.add_argument("checkout", type=Path)
parser.add_argument(
    "--cli", type=Path, help="Also run live Git and session checks with this server executable"
)
parser.add_argument("--live-only", action="store_true", help="Skip fixture checks")
parser.add_argument("--navigate", action="store_true", help="Open every live session in the worktree fixture")
parser.add_argument(
    "--stress", action="store_true", help="Run the layout boundaries and large session fixture only"
)
parser.add_argument(
    "--actions", action="store_true", help="Run live session menu and indexed history tests with --cli"
)
parser.add_argument(
    "--cold",
    choices=["panel", "popup", "closed", "reopen", "both", "disabled", "missing", "github"],
    help="Run one native Sprint cold start with --cli",
)
args = parser.parse_args()
if (args.live_only or args.cold or args.actions or args.navigate) and not args.cli:
    parser.error("--live-only, --navigate, --actions and --cold need --cli")
app = args.app.resolve()
fixture = args.checkout.resolve() / "packages/desktop/apps/desktop/assets/fixture.json"
out = Path(tempfile.mkdtemp(prefix="loom-desktop-")).resolve()
print("Captures:", out, flush=True)
password = secrets.token_hex(20)
env = {
    "HOME": str(out),
    "PATH": f"{out}{os.pathsep}/usr/bin:/bin",
    "TMPDIR": str(out),
    "XDG_DATA_HOME": str(out / "data"),
    "XDG_CACHE_HOME": str(out / "cache"),
    "XDG_STATE_HOME": str(out / "state"),
    "XDG_CONFIG_HOME": str(out / "config"),
    "OPENCODE_SERVER_PASSWORD": password,
    "GIT_CONFIG_NOSYSTEM": "1",
}


def tap(key, t):
    return {"type": "tap", "key": key, "t": t}


def key(name, t=0.35, **mods):
    return {"type": "key", "name": name, "t": t, **mods}


def menu(item):
    return [tap("loom-options", 0.35), tap("popup-item-" + item, 0.85)]


def run(
    name, events=(), mode="vertical", width=1200, live=None, at=4, source=fixture, height=800, plugin=True
):
    case = out / name
    case.mkdir()
    script = case / "events.json"
    script.write_text(json.dumps({"events": events}))
    tree = case / "tree.json"
    cmd = [
        app,
        "--size",
        f"{width}x{height}",
        "--scale",
        "1",
        "--script",
        script,
        "--snap",
        case / "shot.png",
        "--tree",
        tree,
    ]
    if plugin:
        cmd += ["--plugin-dir", MANIFEST.parent if plugin is True else plugin]
    if live:
        cmd += ["--live", "--server", live[0], "--session", live[1], "--realtime", "--at", str(at)]
    else:
        scene = "new-navigation-busy" if mode == "sessions" else "session"
        cmd += [
            "--fixture",
            source,
            "--scene",
            scene,
            "--at",
            str(max(2.6, events[-1]["t"] + 0.3) if events else 2.6),
        ]
    if mode == "sessions":
        cmd += ["--scheme", "light"]
    else:
        cmd += ["--tab-layout", mode]
    result = subprocess.run(
        cmd,
        check=False,
        env={**env, "RUNE_DIRS_ROOT": str(case / "rune")},
        cwd=case,
        capture_output=True,
        text=True,
        timeout=30,
    )
    (case / "desktop.log").write_text(result.stderr)
    if result.returncode or "plugin opencode-worktree-sidebar:" in result.stderr:
        raise RuntimeError(result.stderr[:1000])
    elements = json.loads(tree.read_text())["elements"]
    print(name, flush=True)
    return {e.get("key"): e for e in elements}


def check_focus():
    # Four activity marks, six folder buttons and the roving selection
    # precede the first displaced host action in this fixture.
    fitted = menu("sessions")
    forward = fitted + [key("Tab", 1.1 + i * 0.1) for i in range(12)]
    assert run("forward", forward, "sessions")["location-trigger"]["focused"]
    back = forward + [key("Tab", 2.45, shift=True)]
    assert run("back", back, "sessions")["loom-options"]["focused"]
    assert "popup-item-settings" in run("keyboard-menu", back + [key("Enter", 2.7)], "sessions")
    draft = fitted + [
        tap("loom-options", 1.12),
        tap("popup-item-new", 1.4),
        tap("loom-options", 1.7),
        key("Escape", 1.9),
    ]
    draft += [key("Tab", 2.1 + i * 0.1) for i in range(12)]
    assert run("draft-tab", draft, "sessions")["prompt"]["focused"]

    plugins = out / "plugins"
    extra = plugins / "footer"
    extra.mkdir(parents=True)
    shutil.copytree(MANIFEST.parent, plugins / "loom")
    (extra / "plugin.toml").write_text(
        'id = "test-footer"\nname = "Sample footer"\nversion = "0.1.0"\ncontract = "1.21"\n'
    )
    (extra / "init.js").write_text(
        'const ui = require("@opencode/ui")\n'
        'module.exports = require("@opencode/plugin").defineWindow(ctx => {\n'
        '  ctx.AddSlot({at:"sidebar.footer",id:"extra",render:()=>ui.button({key:"extra",text:"Footer"})})\n'
        "})\n"
    )
    hidden = run("footer-fit", fitted, "sessions", plugin=plugins)
    assert "loom-filter" in hidden
    footer = "js:test-footer:slot:sidebar.footer:extra"
    print("Footer after fit:", hidden[footer]["rect"])
    assert run("footer-back", back, "sessions", plugin=plugins)["loom-options"]["focused"]
    restored = run("footer-restore", fitted + [key("l", 1.5, cmd=True, alt=True)], "sessions", plugin=plugins)
    assert "loom-show" in restored
    _, y, _, h = restored[footer]["rect"]
    assert y > 0 and h > 0 and y + h <= 800


def check_stress():
    check_focus()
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
    data = json.loads(fixture.read_text())
    sample = data["sessions"][0]
    for i in range(2000):
        data["sessions"].append(
            {
                **sample,
                "id": "ses_" + str(i).zfill(24),
                "title": f"Review batch {i}",
                "location": {"directory": f"/demo/project-{i // 10}"},
                "time": {k: v - i * 1000 for k, v in sample["time"].items()},
            }
        )
    large = out / "large.json"
    large.write_text(json.dumps(data))
    scrolled = run(
        "large-scroll",
        menu("side") + [{"type": "scroll", "t": 1.15, "x": 125, "y": 441, "dy": -5300, "dur": 1}],
        source=large,
    )
    visible = [e for key, e in scrolled.items() if key and key.startswith("loom-session-")]
    assert 0 < len(visible) < 100 and any("Review batch" in e.get("label", "") for e in visible)
    results = run(
        "large-filter",
        menu("side")
        + [tap("loom-filter", 1.15), {"type": "type", "t": 1.34, "text": "batch 1999", "every": 0.05}],
        source=large,
    )
    assert [e.get("label") for k, e in results.items() if k and k.startswith("loom-session-")] == [
        "Review batch 1999"
    ]


def check_layout():
    split = run("split")
    assert split["loom-rows"]["rect"][3] > 0 and split["sidebar-list"]["rect"][3] > 0
    for fit, layout in [("side", "vertical"), ("sessions", "sessions")]:
        full = run(fit, menu(fit), layout)
        assert full["loom-rows"]["rect"][3] > 450 and full["sidebar-list"]["rect"][3] == 0
        if layout == "sessions":
            assert full["loom-filter"]["rect"][1] < 80 and "sidebar-actions" not in full
            assert full["nav-sessions-actions"]["rect"][1] >= 800
            visible = [e for k, e in full.items() if k and k.startswith("loom-session-")]
            assert visible[0]["label"].startswith("Add --json") and visible[-1]["label"].startswith(
                "Write a benchmark"
            )
            assert all(0 <= e["rect"][1] <= 800 - e["rect"][3] for e in visible)
    items = run("options", menu("sessions") + [tap("loom-options", 1.45)], "sessions")
    for action in ("new", "search", "automations", "settings"):
        assert "popup-item-" + action in items
    for action, expected in [
        ("new", "Build"),
        ("search", "Projects"),
        ("automations", "Automations"),
        ("settings", "Back to app"),
    ]:
        name = action + "-action"
        run(
            name, menu("sessions") + [tap("loom-options", 1.35), tap("popup-item-" + action, 1.9)], "sessions"
        )
        elements = json.loads((out / name / "tree.json").read_text())["elements"]
        assert any(e.get("text") == expected and e["rect"][0] > 250 for e in elements)
    restored = run("native", menu("side") + [key("l", 1.35, cmd=True, alt=True)])
    assert "loom-show" in restored and restored["sidebar-list"]["rect"][3] > 400
    dock = run("right", [key("r", cmd=True, alt=True)], "horizontal")
    assert dock["loom-rows"]["rect"][0] > 800
    picker = run("picker", [key("e", cmd=True, shift=True)], width=680)
    assert "loom-popup-filter" in picker
    assert all("loom-popup-" + name in picker for name in ("new", "active", "prs", "messages"))
    new = run("choose-folder", [key("e", cmd=True, shift=True), tap("loom-popup-new", 0.8)], width=680)
    assert "loom-choice-list" in new
    inbox = run("inbox", [key("i", cmd=True, alt=True)])
    assert "loom-choice-filter" in inbox and "loom-choice-list" in inbox
    history = run("history", [key("e", cmd=True, shift=True), tap("loom-popup-messages", 0.8)])
    assert "loom-history-filter" in history
    tab = run(
        "hidden-tab", [key("e", cmd=True, shift=True), tap("loom-tabs", 0.8), tap("popup-item-all", 1.4)]
    )
    assert "loom-all" not in tab and "loom-choice-filter" in tab
    opened = run(
        "search",
        [
            key("e", cmd=True, shift=True),
            {"type": "type", "t": 0.7, "text": "upload", "every": 0.05},
            key("Enter", 1.35),
        ],
        width=680,
    )
    assert "loom-popup-filter" not in opened and "Retry uploads" in opened["title"]["text"]
    filtered = run(
        "filtered",
        menu("side")
        + [
            tap("loom-filter", 1.25),
            {"type": "type", "t": 1.45, "text": "upload", "every": 0.05},
            key("ArrowDown", 1.9),
            key("Enter", 2.15),
        ],
    )
    assert any("Retry uploads" in e.get("text", "") and e["rect"][0] > 250 for e in filtered.values())
    filters = [tap("loom-filter-options", 0.4), tap("popup-item-waiting", 0.9)]
    waiting = run("waiting", filters)
    titles = [e.get("label") for k, e in waiting.items() if k and k.startswith("loom-session-")]
    assert titles == ["Explain the tile cache eviction policy"], titles
    cleared = run("cleared", filters + [tap("loom-clear-only", 1.4)])
    assert (
        "loom-clear-only" not in cleared
        and sum(1 for k in cleared if k and k.startswith("loom-session-")) > 1
    )


def check_live(cli):
    repo = out / "checkout"
    repo.mkdir()
    config = out / "config/opencode"
    config.mkdir(parents=True, exist_ok=True)
    helper = [sys.executable, str(Path(__file__).resolve().with_name("services.py"))]
    mcp = {"type": "local", "command": [*helper, "mcp", str(out)]}
    if args.cold == "disabled":
        mcp["disabled"] = True
    if args.actions:
        env["OPENCODE_FLAGS"] = "sqlite_fts"
        (out / "ready").touch()
    servers = {} if args.cold == "missing" else {"linear": mcp}
    (config / "opencode.json").write_text(json.dumps({"plugins": [str(ROOT)], "mcp": {"servers": servers}}))
    if args.cold == "github":
        (out / "github-failure").touch()
    (out / "gh").write_text("#!/bin/sh\nexec " + shlex.join(helper) + ' gh "$@"\n')
    (out / "gh").chmod(0o700)

    def git(*argv):
        subprocess.run(["git", *argv], cwd=repo, env=env, check=True, capture_output=True)

    git("init", "-b", "main")
    git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--allow-empty",
        "-m",
        "Initial",
    )
    directories = [repo]
    for folder in ["refunds", "storefront", "notifications"]:
        directory = out / folder
        git("worktree", "add", "-b", "feat/" + folder, str(directory))
        (directory / "source.ts").write_text("export const value = true")
        directories.append(directory)
    with (out / "server.log").open("w") as log:
        proc = subprocess.Popen(
            [cli, "serve", "--hostname", "127.0.0.1", "--port", "0"],
            cwd=out,
            env=env,
            stdout=subprocess.PIPE,
            stderr=log,
            text=True,
        )
        try:
            url = proc.stdout.readline().strip().split()[-1]
            assert url.startswith("http://127.0.0.1:")
            auth = base64.b64encode(("opencode:" + password).encode()).decode()

            def request(path, payload=None):
                req = urllib.request.Request(
                    url.rstrip("/") + "/api/" + path,
                    headers={"Content-Type": "application/json", "Authorization": "Basic " + auth},
                    data=json.dumps(payload).encode() if payload is not None else None,
                )
                try:
                    with urllib.request.urlopen(req, timeout=15) as response:
                        return json.load(response)
                except urllib.error.HTTPError as error:
                    raise RuntimeError(path, error.code, error.read(800)) from None

            for _ in range(50):
                if any(p["id"] == "opencode-worktree-sidebar" for p in request("plugin")["data"]):
                    break
                Event().wait(0.1)
            else:
                raise RuntimeError("Loom server did not register")
            sprint = "rpc/opencode-worktree-sidebar/linearSprintPrs"
            if args.actions:
                session = request(
                    "session", {"title": "Current checkout", "location": {"directory": str(repo)}}
                )["data"]
                target = request(
                    "session", {"title": "Review storefront", "location": {"directory": str(directories[2])}}
                )["data"]
                active = (url, session["id"])
                history = [
                    key("e", 0.75, cmd=True, shift=True),
                    tap("loom-popup-messages", 1.15),
                    {"type": "type", "t": 1.65, "text": "storefront", "every": 0.05},
                ]
                result = run("indexed", history, live=active)
                assert "loom-history-" + target["id"] in result
                actions = [tap("loom-options", 1.1), tap("popup-item-session", 1.55)]
                result = run("actions", actions, live=active)
                for action in ("rename", "move", "fork", "archive", "global", "local", "read"):
                    assert "popup-item-" + action in result
                run(
                    "rename",
                    actions
                    + [
                        tap("popup-item-rename", 2),
                        key("a", 2.4, cmd=True),
                        {"type": "type", "t": 2.55, "text": "Updated title", "every": 0.04},
                        key("Enter", 3.3),
                    ],
                    live=active,
                    at=4.5,
                )
                assert request("session/" + session["id"])["data"]["title"] == "Updated title"
                move = actions + [tap("popup-item-move", 2)]
                choices = run("move", move, live=active)
                destination = next(
                    k
                    for k, v in choices.items()
                    if k and k.startswith("popup-item-") and v.get("label") == str(directories[2])
                )
                (repo / "wip.txt").write_text("local edits")
                run("moved", move + [tap(destination, 2.5), key("Enter", 3)], live=active, at=4.6)
                assert request("session/" + session["id"])["data"]["location"]["directory"] == str(
                    directories[2]
                )
                assert (repo / "wip.txt").read_text() == "local edits" and not (
                    directories[2] / "wip.txt"
                ).exists()
                run("fork", actions + [tap("popup-item-fork", 2)], live=active)
                assert any(
                    row.get("fork", {}).get("sessionID") == session["id"]
                    for row in request("session?limit=20")["data"]
                )
                run("archive", actions + [tap("popup-item-archive", 2), key("Enter", 2.6)], live=active)
                assert request("session/" + session["id"])["data"]["time"].get("archived")
                run(
                    "undo",
                    actions + [tap("popup-item-archive", 2), key("Enter", 2.6), tap("toast-action-0", 3.4)],
                    live=(url, target["id"]),
                    at=4.7,
                )
                assert not request("session/" + target["id"])["data"]["time"].get("archived")
                return
            if args.cold:
                session = request("session", {"title": "Checkout", "location": {"directory": str(repo)}})[
                    "data"
                ]
                events = (
                    [key("e", 0.65, cmd=True, shift=True), tap("loom-popup-prs", 1.05)]
                    if args.cold not in ("panel", "both")
                    else [tap("loom-options", 0.65), tap("popup-item-prs", 1.05)]
                )
                events.append(
                    tap(
                        "loom-source-sprint"
                        if args.cold in ("panel", "both")
                        else "loom-popup-source-sprint",
                        1.65,
                    )
                )
                if args.cold == "both":
                    events.extend(
                        [
                            key("e", 1.95, cmd=True, shift=True),
                            tap("loom-popup-prs", 2.25),
                            tap("loom-popup-source-sprint", 2.55),
                        ]
                    )
                if args.cold in ("closed", "reopen"):
                    events.append(key("Escape", 2.1))
                if args.cold == "reopen":
                    events.extend([key("e", 3.4, cmd=True, shift=True), tap("loom-popup-prs", 3.85)])

                def register():
                    # The script clock starts after GPU initialization. Give
                    # Escape time to dismiss the view on a busy test machine.
                    Event().wait(4.3 if args.cold == "closed" else 2.9)
                    assert not (out / "calls").exists()
                    (out / "ready").touch()
                    return monotonic()

                with ThreadPoolExecutor(max_workers=1) as executor:
                    started = executor.submit(register)
                    run(
                        args.cold, events, live=(url, session["id"]), at=7.5 if args.cold == "reopen" else 6.4
                    )
                    elapsed = monotonic() - started.result()
                tree = json.loads((out / args.cold / "tree.json").read_text())
                if args.cold in ("disabled", "missing"):
                    assert not (out / "calls").exists()
                    assert any("Linear tools unavailable" in e.get("text", "") for e in tree["elements"])
                    return
                if args.cold == "github":
                    assert (out / "calls").exists()
                    assert not any(e.get("text") == "Demo PR" for e in tree["elements"])
                    assert any(
                        "GitHub" in e.get("text", "") for e in tree["elements"] if "switcher" in e["path"]
                    )
                    return
                if args.cold == "closed":
                    assert not (out / "calls").exists()
                    assert not any(e.get("key") == "loom-popup-source-sprint" for e in tree["elements"])
                    return
                texts = [e["text"] for e in tree["elements"] if "pr-list" in e["path"] and "text" in e]
                assert (
                    "Demo PR" in texts and "example/demo #17" in texts and "DEMO-1 · Check checkout" in texts
                ), texts
                if args.cold == "both":
                    assert texts.count("Demo PR") == 2, texts
                assert elapsed < 10
                assert (out / "calls").read_text().splitlines() == [
                    "get_user",
                    "list_cycles",
                    "list_issues",
                    "get_issue",
                ]
                print(f"Native Sprint visible within {elapsed:.2f}s of releasing registration")
                if args.cold == "panel":
                    settings = events + [tap("loom-teams", 2.3)]
                    controls = run("teams", settings, live=(url, session["id"]))
                    assert "loom-team-team" in controls
                    run(
                        "hidden",
                        settings + [tap("loom-team-team", 3.1), key("Escape", 3.6)],
                        live=(url, session["id"]),
                        at=5,
                    )
                    contents = json.loads((out / "hidden/tree.json").read_text())["elements"]
                    assert any(e.get("text") == "No open pull requests" for e in contents)
                    assert not any(e.get("text") == "Demo PR" for e in contents)
                return
            first = request(sprint, {"input": {"directories": []}})["output"]
            assert first["status"] == "unavailable" and first.get("refreshing"), first
            start = monotonic()
            (out / "ready").touch()
            for _ in range(10):
                Event().wait(0.3)
                result = request(sprint, {"input": {"directories": [], "poll": True}})["output"]
                if not result.get("refreshing"):
                    break
            assert result["tickets"] and result["tickets"][0]["prs"][0]["number"] == 17, result
            assert monotonic() - start < 10
            assert set((out / "calls").read_text().splitlines()) == {
                "get_user",
                "list_cycles",
                "list_issues",
                "get_issue",
            }
            print(f"Linear: {monotonic() - start:.2f}s after registration released")
            sessions = []
            for i in range(10):
                folder = directories[i % len(directories)]
                sessions.append(
                    request(
                        "session",
                        {"title": f"Review {folder.name} {i}", "location": {"directory": str(folder)}},
                    )["data"]
                )
            target = sessions[2]
            result = run(
                "live",
                menu("side") + [tap("loom-session-" + target["id"], 2.6)],
                live=(url, sessions[0]["id"]),
            )
            assert any(e.get("text") == target["title"] and e["rect"][0] > 250 for e in result.values())
            tree = json.loads((out / "live/tree.json").read_text())
            assert not any("Could not refresh" in e.get("text", "") for e in tree["elements"])
            texts = [e.get("text") for e in tree["elements"] if "loom-rows" in e["path"]]
            assert "feat/storefront" in texts and "✱ 1" in texts, texts
            assert all(s["title"] in texts for s in sessions)
            for query in ("feat/storefront", "refunds"):
                matches = run(
                    "find-" + query.split("/")[-1],
                    menu("side")
                    + [
                        tap("loom-filter", 1.6),
                        {"type": "type", "t": 1.85, "text": query, "every": 0.04},
                    ],
                    live=(url, sessions[0]["id"]),
                )
                directory = str(out / query.split("/")[-1])
                assert {k for k in matches if k and k.startswith("loom-dir-")} == {"loom-dir-" + directory}
                assert {k for k in matches if k and k.startswith("loom-session-")} == {
                    "loom-session-" + s["id"] for s in sessions if s["location"]["directory"] == directory
                }
            if args.navigate:
                for i, session in enumerate(sessions):
                    start = sessions[(i + 1) % len(sessions)]
                    directory = directories[i % len(directories)]
                    assert session["location"]["directory"] == str(directory)
                    branch = "main" if directory == repo else "feat/" + directory.name
                    result = run(
                        f"open-{i}",
                        menu("side") + [tap("loom-session-" + session["id"], 2.2)],
                        live=(url, start["id"]),
                    )
                    assert (
                        result["title-" + session["id"] + ":" + session["title"]]["text"] == session["title"]
                    )
                    assert result["location-trigger"]["label"].split(" / ")[-1] == directory.name
                    tree = json.loads((out / f"open-{i}/tree.json").read_text())
                    path = "loom-dir-" + urllib.parse.quote(str(directory), safe="") + "/"
                    info = [e.get("text") for e in tree["elements"] if path in e["path"]]
                    assert branch in info and ("✱ 1" in info) == (directory != repo), info

            # A write from another client must reach this window via the RPC
            # event stream, even when the changed worktree isn't active.
            def change_other_folder():
                Event().wait(1.8)
                directory = directories[1]
                (directory / "extra.txt").write_text("new")
                response = request(
                    "rpc/opencode-worktree-sidebar/gitStage",
                    {"input": {"directory": str(directory), "paths": ["extra.txt"]}},
                )
                assert response["output"]["ok"], response

            with ThreadPoolExecutor(max_workers=1) as executor:
                write = executor.submit(change_other_folder)
                run("event", menu("side"), live=(url, sessions[0]["id"]))
                write.result()
            tree = json.loads((out / "event/tree.json").read_text())
            assert any(e.get("text") == "✱ 2" and "loom-rows" in e["path"] for e in tree["elements"])
            run(
                "draft",
                menu("side") + [tap("loom-add-" + str(directories[2]), 2.4)],
                live=(url, sessions[0]["id"]),
            )
            tree = json.loads((out / "draft/tree.json").read_text())
            assert any(e.get("text") == "feat/storefront" and e["rect"][0] > 250 for e in tree["elements"])
            for i in range(104):
                request("session", {"title": f"Recent {i}", "location": {"directory": str(repo)}})
            run(
                "older",
                menu("side")
                + [
                    tap("loom-filter", 1.9),
                    {"type": "type", "t": 2.1, "text": "review storefront 2", "every": 0.04},
                ],
                live=(url, sessions[0]["id"]),
            )
            tree = json.loads((out / "older/tree.json").read_text())
            assert any(
                e.get("text") == target["title"] and "loom-rows" in e["path"] for e in tree["elements"]
            )
            assert not any("Could not refresh" in e.get("text", "") for e in tree["elements"])
        finally:
            proc.terminate()
            proc.wait(timeout=10)


if args.stress:
    check_stress()
elif not args.live_only and not args.cold and not args.actions and not args.navigate:
    check_layout()
if args.cli:
    check_live(args.cli.resolve())
