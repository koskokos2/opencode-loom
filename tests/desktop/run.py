"""Run the actual packaged Loom window in a disposable Desktop 2.6.7 profile."""

import argparse
import base64
import json
import os
import plistlib
import secrets
import shlex
import shutil
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from time import monotonic

from capture import check_capture
from sidebar import option
from drive import replay
from workspace import desktop_workspace, seed_browser

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / json.loads((ROOT / "package.json").read_text())["exports"]["./gui-experimental"]
parser = argparse.ArgumentParser()
parser.add_argument("app", type=Path)
parser.add_argument("checkout", type=Path)
parser.add_argument("--keep-captures", action="store_true", help="Keep successful captures for 24 hours")
parser.add_argument(
    "--packed", type=Path, help="Check a trusted unpacked Loom directory with its production node_modules"
)
parser.add_argument(
    "--cli", type=Path, help="Also run live Git and session checks with this server executable"
)
parser.add_argument("--live-only", action="store_true", help="Skip fixture checks")
parser.add_argument("--linear", action="store_true", help="Simulate switching accounts in the native dialog")
parser.add_argument("--settings", action="store_true", help="Check native settings and redacted diagnostics")
parser.add_argument("--sidebar", action="store_true", help="Test sidebar search focus and fallback")
parser.add_argument("--search", action="store_true", help="Exercise combined search and indexed messages")
parser.add_argument("--git", action="store_true", help="Test native Git actions using only file remotes")
parser.add_argument(
    "--recovery", action="store_true", help="Test named Git backups and restore in an isolated checkout"
)
parser.add_argument(
    "--inbox", action="store_true", help="Test Inbox notices and snoozes in a disposable repository"
)
parser.add_argument("--moves", action="store_true", help="Move a session while a local model is responding")
parser.add_argument("--activity", action="store_true", help="Test activity marks and shared edits with --cli")
parser.add_argument(
    "--groups",
    action="store_true",
    help="Exercise folder drag and search, plus branch suggestions with --cli",
)
parser.add_argument(
    "--aliases", action="store_true", help="Test saving, choosing and remembering draft models"
)
parser.add_argument(
    "--installed",
    action="store_true",
    help="Discover the checkout through a disposable server and restart Desktop",
)
parser.add_argument("--navigate", action="store_true", help="Open every live session in the worktree fixture")
parser.add_argument("--embed", action="store_true", help="Launch an isolated macOS window with real Chromium")
parser.add_argument(
    "--dashboard", action="store_true", help="Verify native pull request filters, preview and detail tabs"
)
parser.add_argument(
    "--changes", action="store_true", help="Exercise the packaged Git changes viewer with Chromium"
)
parser.add_argument(
    "--panels", action="store_true", help="Exercise installed panel expansion and restoration"
)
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
parser.add_argument("--review", action="store_true", help="Review disposable PRs using a local gh stand-in")
parser.add_argument("--reader", action="store_true", help="Restore long review discussions and PR sections")
parser.add_argument(
    "--comments", action="store_true", help="Exercise native review actions against disposable GitHub data"
)
parser.add_argument(
    "--decisions", action="store_true", help="Test reviews, checks and merges against simulated GitHub"
)
parser.add_argument("--pr-diff", action="store_true", help="Open a PR's diff from its threads and a restart")
parser.add_argument("--pr-live", action="store_true", help="Push to a PR while its diff is open")
parser.add_argument("--diff-review", action="store_true", help="Exercise review actions in the embedded diff")
parser.add_argument(
    "--panel-windows", action="store_true", help="Check expanded panel ownership across two isolated windows"
)
parser.add_argument(
    "--images", action="store_true", help="Compare two local PNG revisions in the embedded diff"
)
parser.add_argument(
    "--diff-write", action="store_true", help="Exercise embedded staging and commits in a disposable checkout"
)
parser.add_argument("--bulk-stage", action="store_true", help="Stage and unstage 1,075 local files")
parser.add_argument(
    "--retention", action="store_true", help="Open 49 local session tabs and check draft protection"
)
args = parser.parse_args()
if args.retention or args.packed:
    args.installed = True
if any((args.diff_review, args.diff_write, args.images, args.bulk_stage, args.pr_diff, args.pr_live)):
    args.changes = True
if args.reader or args.comments or args.decisions:
    args.dashboard = True
if args.panels or args.embed or args.changes or args.dashboard or args.review:
    args.installed = True
live_case = any(
    (
        args.live_only,
        args.panel_windows,
        args.cold,
        args.actions,
        args.navigate,
        args.installed,
        args.moves,
        args.search,
        args.inbox,
        args.git,
        args.recovery,
    )
)
if live_case and not args.cli:
    parser.error("Live cases require --cli")
app = args.app.resolve()
info = app.parent.parent / "Info.plist"
desktop_version = plistlib.loads(info.read_bytes())["CFBundleShortVersionString"] if info.exists() else ""
TARGET = os.environ.get("LOOM_TEST_DESKTOP_VERSION", "2.6.7")
if desktop_version and desktop_version != TARGET:
    parser.error(f"Expected Desktop {TARGET}, got {desktop_version}")
print("Desktop:", desktop_version or app.name, flush=True)
fixture = args.checkout.resolve() / "packages/desktop/apps/desktop/assets/fixture.json"
password = secrets.token_hex(20)
server_pid = None
SLOW = "LOOM_TEST_CLOCK" in os.environ


def tap(key, t, *, secondary=False):
    return {"type": "secondary-click" if secondary else "tap", "key": key, "t": t}


def key(name, t=0.35, **mods):
    return {"type": "key", "name": name, "t": t, **mods}


def menu(item):
    return [tap("loom-filter-options", 0.35, secondary=True), tap("popup-item-" + item, 0.85)]


def run(
    name,
    events=(),
    mode="vertical",
    width=1200,
    live=None,
    at=4,
    source=fixture,
    height=800,
    plugin=True,
    writes=False,
    scene=None,
    language=None,
    fixture_at=None,
    reloads=0,
    scale=1,
    scheme="light",
    reduced_motion=False,
    exact=False,
    until=None,
):
    # A live script moves on as soon as the app is ready. `exact` keeps it on the clock, for checks that time something
    # or that nothing happens. `until` ends it when a text appears, to catch an action halfway.
    case = out / name
    case.mkdir()
    script = case / "events.json"
    script.write_text(
        json.dumps({"events": [{k: v for k, v in event.items() if k != "after"} for event in events]})
    )
    tree = case / "tree.json"
    # The inspector applies a whole drag at once.
    on_clock = not live or exact or SLOW or any(event.get("type") == "drag" for event in events)
    cmd = [app, "--size", f"{width}x{height}", "--scale", str(scale)]
    if on_clock:
        cmd += ["--script", script, "--snap", case / "shot.png", "--tree", tree]
    profile = case / "rune"
    if reduced_motion:
        cmd.append("--reduced-motion")
    if live and (args.installed or args.inbox or writes):
        assert live[0].startswith("http://127.0.0.1:")
        cmd += ["--harness-writes"]
    if live and args.installed:
        profile = out / "isolated-profile"
        if isinstance(plugin, Path):
            cmd += ["--plugin-dir", plugin]
    elif plugin:
        cmd += ["--plugin-dir", MANIFEST.parent if plugin is True else plugin]
        if live and args.inbox and plugin is True:
            profile = out / "inbox-profile"
    if live:
        cmd += ["--live", "--server", live[0], "--session", live[1], "--realtime"]
        if on_clock:
            cmd += ["--at", str(at)]
    else:
        scene = scene or ("new-navigation-busy" if mode == "sessions" else "session")
        if language:
            cmd += ["--language", language]
        if fixture_at is None:
            fixture_at = max(2.6, events[-1]["t"] + (1.2 if args.groups else 0.3)) if events else 2.6
        cmd += [
            "--fixture",
            source,
            "--scene",
            scene,
            "--at",
            str(fixture_at),
        ]
    if mode == "sessions":
        cmd += ["--scheme", scheme]
    else:
        cmd += ["--tab-layout", mode]
    settings = {**env, "RUNE_DIRS_ROOT": str(profile)}
    started = monotonic()
    if on_clock:
        result = subprocess.run(
            cmd,
            check=False,
            env=settings,
            cwd=case,
            capture_output=True,
            text=True,
            timeout=max(30, at + 12),
        )
        code, log = result.returncode, result.stderr
        (case / "desktop.log").write_text(log)
    else:
        code, log = replay(cmd, case, settings, events, at, server_pid, until, "OPENCODE_BROWSER_LIVE_TEST" in env)
    logs = [line for line in log.splitlines() if "plugin opencode-worktree-sidebar:" in line]
    if code or len(logs) != reloads or any("reloaded: compile " not in line for line in logs):
        raise RuntimeError(log[:1000])
    capture = json.loads(tree.read_text())
    check_capture(case, capture, log)
    if live and "LOOM_TEST_TIMES" in os.environ:
        print(f"TIME {name} {at} {monotonic() - started:.1f} {'clock' if on_clock else 'ready'}", flush=True)
    elements = capture["elements"]
    print(name, flush=True)
    return {e.get("key"): e for e in elements}


def check_aliases():
    data = json.loads(fixture.read_text())
    directory = data["sessions"][0]["location"]["directory"]
    plus = "loom-add-" + directory
    saved = run(
        "saved",
        menu("aliases")
        + [tap("loom-save-model", 1.1), key("Enter", 1.5), key("Escape", 1.85), tap(plus, 2.1)],
    )
    assert saved["loom-alias-choices"]["rect"][3] >= 96 and "loom-default-model" in saved

    # Seed a 2.5 alias using another model and effort than the active one.
    model = data["models"][1]
    alias = {
        "id": "sample",
        "providerID": model["provider"],
        "modelID": model["id"],
        "name": "Review",
        "variant": model["variants"][0],
    }
    plugin = out / "seeded"
    shutil.copytree(MANIFEST.parent, plugin)
    init = plugin / "init.js"
    seed = 'ctx.services.Store.Value("aliases",{list:[]}).Set(' + json.dumps({"list": [alias]}) + ")"
    init.write_text(init.read_text().replace("const data =", seed + "\n  const data ="))
    start = [tap(plus, 0.45)]
    from alias_editor import check_editor

    check_editor(run, menu("aliases"), start, plugin, model, tap)
    pick = start + [tap("loom-remember", 0.8), tap("loom-alias-sample", 1.1)]
    new = [key("e", 1.7, cmd=True, shift=True), tap("loom-popup-new", 2.1), key("Enter", 2.55)]
    for name, events in [
        ("selected", pick),
        ("remembered", pick + [tap(plus, 1.75)]),
        ("popup-alias", new + [tap("loom-alias-sample", 2.95)]),
    ]:
        rows = run(name, events, plugin=plugin)
        assert "loom-remember" not in rows and rows["model-name"]["text"] == model["name"]
        elements = json.loads((out / name / "tree.json").read_text())["elements"]
        assert alias["variant"] in rows["model"]["label"].lower() or any(
            "effort" in e["path"] and e.get("text", "").lower() == alias["variant"] for e in elements
        )
    assert "loom-remember" in run("independent", pick + new, plugin=plugin)
    x, y, w, h = run("strip", plugin=plugin)[plus]["rect"]
    hold = {"type": "drag", "t": 1.9, "x": x + w / 2, "y": y + h / 2, "dx": 0, "dy": 0, "dur": 0.7}
    held = run("hold", pick + [tap(plus, 1.75), hold], plugin=plugin, fixture_at=3.4)
    assert "loom-remember" in held
    picker = run("picker", start + [tap("loom-other-model", 1.1)], plugin=plugin)
    assert "model-presets-search" in picker or "picker-search" in picker
    remembered = new + [
        tap("loom-remember", 2.9),
        tap("loom-default-model", 3.3),
        key("e", 3.9, cmd=True, shift=True),
        tap("loom-popup-new", 4.25),
    ]
    buttons = run("ask-buttons", remembered, plugin=plugin)
    ask = next(k for k in buttons if k and k.startswith("loom-ask-"))
    for name, event in [("ask-click", tap(ask, 4.7)), ("ask-key", key("Enter", 4.7, shift=True))]:
        assert "loom-remember" in run(name, remembered + [event], plugin=plugin)
    start = [key("e", cmd=True, shift=True)]
    assert "loom-history-filter" in run("reverse", start + [key("Tab", 0.9, shift=True)])
    assert "loom-choice-filter" in run("forward", start + [key("Tab", 0.9)])
    jump = start + [key("5", 0.9, cmd=True)]
    assert "loom-history-filter" in run("jump", jump)
    assert "loom-tabs" not in run("close", jump + [key("w", 1.4, cmd=True)])
    hidden = start + [tap("loom-tabs", 0.8), tap("popup-item-active", 1.2), key("Tab", 1.6)]
    rows = run("skip-inbox", hidden)
    assert "loom-choice-filter" in rows and "loom-popup-active" not in rows


def check_stress():
    from geometry import check_boundaries, check_geometry
    from lifecycle import check_lifecycle
    from sidebar import check_focus

    check_geometry(out, run, tap, key, MANIFEST.parent, fixture, menu)
    check_focus(out, run, tap, key, menu, MANIFEST.parent)
    check_lifecycle(out, run, tap, key, MANIFEST.parent)
    check_boundaries(run, key)


def running_scene(name, *args, waiting=(), **kwargs):
    # Settled scenes in 2.6.6 clear background runs before the first frame.
    source = out / ("waiting.json" if waiting else "running.json")
    if not source.exists():
        data = json.loads(fixture.read_text())
        data["status_events"] = [
            {"type": "session.execution.started", "t": 0.2, "data": {"sessionID": identity}}
            for identity in data["running"]
        ]
        data["requests"] += [
            {"sessionID": row["id"], "id": "per_waiting_" + row["id"]}
            for row in data["sessions"]
            if row["title"] in waiting
        ]
        source.write_text(json.dumps(data))
    return run(name, *args, **kwargs, source=source, scene="status")


def check_layout():
    from appearance import check_appearance
    from inbox import check_inbox
    from palette import check_palette

    check_appearance(out, run, tap, key, fixture)
    check_palette(run, tap, key)
    launcher = "plugin-titlebar-opencode-worktree-sidebar.sessions"
    split = run("split", menu("split"), "sessions")
    assert launcher not in split
    sidebar = run("sidebar-default", mode="sessions")
    assert launcher not in sidebar and "loom-filter-options" in sidebar and "loom-options" not in sidebar
    from sidebar import check_filters

    check_filters(out, run, tap, key)
    jump = next(k for k in sidebar if k and k.startswith("loom-jump-"))
    for name, target in [("strip", jump), ("row", jump.replace("loom-jump-", "loom-session-"))]:
        actions = run("context-" + name, [tap(target, 0.7, secondary=True)], "sessions")
        assert all(
            "popup-item-" + entry in actions for entry in ["read", "changes", "local", "global"]
        )
        assert "popup-item-since" not in actions
    assert sidebar["sidebar-list"]["rect"][3] == 0 and sidebar["nav-sessions-actions"]["rect"][1] >= 800
    toggle = [key("l", t, cmd=True, alt=True) for t in (0.6, 1.25)]
    assert run("sidebar-toggle-back", toggle, "sessions")["sidebar-list"]["rect"][3] == 0
    via_menu = run("sidebar-sessions", menu("switcher"), "sessions")
    assert "loom-popup-filter" in via_menu
    assert split["loom-rows"]["rect"][3] > 0 and split["sidebar-list"]["rect"][3] > 0
    for fit, layout in [("side", "vertical"), ("sessions", "sessions")]:
        full = run(fit, menu(fit), layout)
        assert launcher not in full
        assert full["loom-rows"]["rect"][3] > 450 and full["sidebar-list"]["rect"][3] == 0
        if layout == "sessions":
            assert full["loom-filter"]["rect"][1] < 80 and "sidebar-actions" not in full
            assert full["nav-sessions-actions"]["rect"][1] >= 800
            visible = [e for k, e in full.items() if k and k.startswith("loom-session-")]
            assert visible[0]["label"].startswith("Add --json") and visible[-1]["label"].startswith(
                "Write a benchmark"
            )
            assert all(0 <= e["rect"][1] <= 800 - e["rect"][3] for e in visible)
    items = run("options", menu("sessions") + [tap("loom-filter-options", 1.45, secondary=True)], "sessions")
    for action in ("new", "search", "automations", "settings"):
        assert "popup-item-" + action in items
    for action, expected in [
        ("new", "Build"),
        ("search", "Projects"),
        ("automations", "Automations"),
        ("settings", "Back to app"),
    ]:
        name = action + "-action"
        rows = run(
            name,
            menu("sessions")
            + [tap("loom-filter-options", 1.35, secondary=True), tap("popup-item-" + action, 1.9)],
            "sessions",
        )
        if action == "search":
            assert "switcher-input" in rows
            continue
        elements = json.loads((out / name / "tree.json").read_text())["elements"]
        assert any(e.get("text") == expected and e["rect"][0] > 250 for e in elements)
    restored = run("native", menu("side") + [key("l", 1.35, cmd=True, alt=True)])
    assert launcher not in restored
    assert "loom-show" in restored and restored["sidebar-list"]["rect"][3] > 400
    dock = run("right", [key("r", cmd=True, alt=True)], "horizontal")
    assert dock["loom-rows"]["rect"][0] > 800
    picker = run("picker", [key("e", cmd=True, shift=True)], width=680)
    assert "loom-popup-filter" in picker
    assert all("loom-popup-" + name in picker for name in ("new", "active", "prs", "messages"))
    new = run("choose-folder", [key("e", cmd=True, shift=True), tap("loom-popup-new", 0.8)], width=680)
    assert "loom-choice-list" in new
    check_inbox(out, running_scene, tap, key)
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
    filters = [
        tap("loom-filter-options", 0.4, secondary=True),
        {"type": "move", "key": "popup-item-activity", "t": 0.9},
        tap("popup-item-waiting", 1.35),
    ]
    waiting = run("waiting", filters)
    assert waiting["loom-only-label"]["text"] == "1 waiting for you"
    assert waiting["loom-clear-only"]["label"] == "Show all"
    titles = [e.get("label") for k, e in waiting.items() if k and k.startswith("loom-session-")]
    assert titles == ["Explain the tile cache eviction policy"], titles
    cleared = run("cleared", filters + [tap("loom-clear-only", 1.9)])
    assert (
        "loom-clear-only" not in cleared
        and sum(1 for k in cleared if k and k.startswith("loom-session-")) > 1
    )


def check_live(cli):
    version = subprocess.check_output([cli, "--version"], text=True, env=env).strip()
    print(version, flush=True)
    if version.split()[-1].removeprefix("v") != TARGET:
        parser.error("Use the CLI bundled with Desktop " + TARGET)
    repo = out / "checkout"
    repo.mkdir()
    config = out / "config/opencode"
    config.mkdir(parents=True, exist_ok=True)
    helper = [sys.executable, str(Path(__file__).resolve().with_name("services.py"))]
    mcp = {"type": "local", "command": [*helper, "mcp", str(out)]}
    if args.cold == "disabled":
        mcp["disabled"] = True
    if args.actions or args.installed or args.sidebar or args.search or args.inbox:
        env["OPENCODE_FLAGS"] = "sqlite_fts"
        (out / "ready").touch()
    servers = {} if args.cold == "missing" else {"linear": mcp}
    plugin_root = ROOT
    if args.installed:
        # A GUI edit invalidates Desktop's per-content trust record. Take a
        # stable snapshot using the same file set as the distributable.
        plugin_root = out / "plugin"
        plugin_root.mkdir()
        package = args.packed.resolve() if args.packed else ROOT
        for entry in ("package.json", "CHANGELOG.md"):
            shutil.copy2(package / entry, plugin_root / entry)
        for entry in ("src", "gui"):
            shutil.copytree(package / entry, plugin_root / entry)
        (plugin_root / "node_modules").symlink_to(
            (package / "node_modules").resolve(strict=True), target_is_directory=True
        )
        if args.review:
            # Never inspect or modify the user's clipboard.
            picker = plugin_root / "gui/review-picker.js"
            code = picker.read_text().replace(
                "System.ClipboardTextAsync()", 'Promise.reject(new Error("Denied"))'
            )
            assert "ClipboardTextAsync" not in code
            picker.write_text(code)
        if args.embed:
            from embed import prepare_embed

            prepare_embed(out, plugin_root / "gui", repo)
        if args.diff_write:
            from diff_write import stub_model

            stub_model(plugin_root)
    settings = {"plugins": [str(plugin_root)], "mcp": {"servers": servers}}
    if args.moves or args.activity or args.git or args.recovery:
        from moves import check_moves, model

        provider = model(settings)
        if args.activity:
            provider.checkout = repo
    (config / "opencode.json").write_text(json.dumps(settings))
    if args.cold == "github":
        (out / "github-failure").touch()
    (out / "gh").write_text("#!/bin/sh\nexec " + shlex.join(helper) + ' gh "$@"\n')
    (out / "gh").chmod(0o700)

    def git(*argv):
        subprocess.run(["git", *argv], cwd=repo, env=env, check=True, capture_output=True)

    git("init", "-b", "main")
    if args.dashboard or args.review or args.changes or args.panel_windows:
        env["GIT_ALLOW_PROTOCOL"] = "file"
        if args.dashboard:
            (out / "dashboard").touch()
        git("remote", "add", "origin", "https://github.com/example/demo.git")
    if args.git or args.recovery or args.review:
        env["GIT_ALLOW_PROTOCOL"] = "file"
        git("config", "user.name", "Test")
        git("config", "user.email", "test@example.invalid")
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
    if args.review:
        (out / "review-head").write_bytes(
            subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, env=env)
        )
    if args.groups or args.search or args.inbox:
        from groups import prepare

        second = prepare(out, env, git)
    for folder in ["refunds", "storefront", "notifications"]:
        directory = out / folder
        git("worktree", "add", "-b", "feat/" + folder, str(directory))
        (directory / "source.ts").write_text("export const value = true")
        directories.append(directory)
    with (out / "server.log").open("w") as log:

        def start_server():
            global server_pid
            process = subprocess.Popen(
                [cli, "serve", "--hostname", "127.0.0.1", "--port", "0"],
                cwd=out,
                env=env,
                stdout=subprocess.PIPE,
                stderr=log,
                text=True,
            )
            server_pid = process.pid
            return process

        def endpoint(process):
            line = process.stdout.readline().strip()
            if not line or not line.split()[-1].startswith("http://127.0.0.1:"):
                raise RuntimeError("No local endpoint; check the isolated server log")
            return line.split()[-1]

        proc = start_server()
        try:
            url = endpoint(proc)
            auth = base64.b64encode(("opencode:" + password).encode()).decode()

            def request(path, payload=None, method=None):
                req = urllib.request.Request(
                    url.rstrip("/") + "/api/" + path,
                    headers={"Content-Type": "application/json", "Authorization": "Basic " + auth},
                    data=json.dumps(payload).encode() if payload is not None else None,
                    method=method,
                )
                try:
                    with urllib.request.urlopen(req, timeout=15) as response:
                        return None if response.status == 204 else json.load(response)
                except urllib.error.HTTPError as error:
                    raise RuntimeError(path, error.code, error.read(800)) from None

            def check_registration(expected=True):
                for _ in range(50):
                    plugins = request("plugin")["data"]
                    count = sum(p["id"] == "opencode-worktree-sidebar" for p in plugins)
                    if count == int(expected):
                        return
                    Event().wait(0.1)
                raise RuntimeError(f"Expected {int(expected)} Loom server registrations, found {count}")

            def restart(expected):
                nonlocal proc, url
                proc.terminate()
                proc.wait(timeout=10)
                proc = start_server()
                url = endpoint(proc)
                check_registration(expected)

            check_registration()
            sprint = "rpc/opencode-worktree-sidebar/linearSprintPrs"
            if args.recovery:
                from recovery import check_recovery

                return check_recovery(out, run, tap, key, git, env, request, url, repo, MANIFEST.parent)
            if args.panel_windows:
                from panels import check_panel_windows

                return check_panel_windows(out, run, tap, key, request, url, directories)
            if args.git:
                from git_actions import check_git

                return check_git(out, run, tap, key, git, env, request, url, repo)
            if args.inbox:
                from inbox import live_inbox

                return live_inbox(out, run, tap, key, git, request, url, directories, MANIFEST.parent)
            if args.search:
                from search import check_search

                return check_search(out, run, tap, key, request, url, directories, second, MANIFEST.parent)
            if args.activity:
                from activity import live_activity

                def remote(waiting, idle):
                    from remote import check_remote

                    check_remote(out, run, tap, url, MANIFEST.parent, cli, env, waiting, idle)

                return live_activity(out, run, tap, key, request, url, repo, provider, remote)
            if args.moves:
                return check_moves(out, run, tap, key, directories, git, request, url, provider)
            if args.sidebar:
                from sidebar import check_live_sidebar

                return check_live_sidebar(
                    out, run, tap, key, menu, MANIFEST.parent, repo, env, git, url, request
                )
            if args.groups:
                from groups import check_branches

                return check_branches(
                    out, run, tap, key, request, url, directories[1], second, MANIFEST.parent
                )
            if args.installed:
                from installed import check_install

                session = request(
                    "session", {"title": "Test navigation", "location": {"directory": str(repo)}}
                )["data"]
                other = request(
                    "session", {"title": "Other session", "location": {"directory": str(directories[1])}}
                )["data"]

                def launch(name, events=(), at=4, plugin=True, active=session["id"], **options):
                    return run(name, events, "sessions", live=(url, active), at=at, plugin=plugin, **options)

                if args.packed:
                    from installed import check_packed

                    return check_packed(
                        out, launch, tap, key, config / "opencode.json", restart, check_registration
                    )
                if args.retention:
                    from settings import check_retention

                    return check_retention(out, launch, request, repo, session)
                if args.embed:
                    from embed import check_embed

                    return check_embed(out, app, env, url, repo, request, launch, tap, run, key)
                if args.changes:
                    seed_browser(out / "isolated-profile")
                    if args.bulk_stage:
                        from bulk_stage import check_bulk_stage

                        return check_bulk_stage(out, env, repo, git, launch, tap, key)
                    if args.images:
                        from images import check_images

                        return check_images(out, env, repo, git, launch, tap, key)
                    if args.diff_write:
                        from diff_write import check_diff_write

                        return check_diff_write(out, env, repo, git, launch, tap, key)
                    if args.diff_review:
                        from diff_review import check_diff_review

                        return check_diff_review(out, env, launch, tap, key)
                    if args.pr_diff or args.pr_live:
                        from changes import check_pr_diff, check_pr_live

                        check = check_pr_diff if args.pr_diff else check_pr_live
                        return check(out, env, repo, git, launch, tap, key, session)
                    from changes import check_changes

                    return check_changes(out, env, repo, git, launch, tap, key, session, directories)
                if args.panels:
                    from panels import check_panels

                    return check_panels(out, launch, tap, key, session, other, request)
                if args.decisions:
                    from decisions import check_decisions

                    return check_decisions(out, launch, tap, key)
                if args.comments:
                    from comments import check_comments

                    return check_comments(out, launch, tap, key, repo, env, git)
                if args.reader:
                    from reader import check_reader

                    return check_reader(out, launch, tap, key)
                if args.dashboard:
                    from dashboard import check_dashboard

                    return check_dashboard(out, env, repo, launch, tap, key)
                if args.review:
                    from review import check_review

                    return check_review(out, env, repo, launch, tap, key, request)
                return check_install(out, launch, tap, key, session, other)
            if args.actions:
                session = request(
                    "session", {"title": "Current checkout", "location": {"directory": str(repo)}}
                )["data"]
                target = request(
                    "session", {"title": "Review storefront", "location": {"directory": str(directories[2])}}
                )["data"]
                active = (url, session["id"])
                from moves import popup_actions

                popup_actions(run, tap, key, active, target)
                history = [
                    key("e", 0.75, cmd=True, shift=True),
                    tap("loom-popup-messages", 1.15),
                    {"type": "type", "t": 1.65, "text": "storefront", "every": 0.05},
                ]
                result = run("indexed", history, live=active)
                assert "loom-history-" + target["id"] in result
                actions = [tap("loom-filter-options", 1.1, secondary=True), tap("popup-item-session", 1.55)]
                result = run("actions", actions, live=active)
                from groups import plain_menu

                labels = plain_menu(out, "actions")
                assert labels[0] in ("Mark as read", "Mark as unread"), labels
                assert labels[1:] == [
                    "Rename",
                    "Move",
                    "Fork",
                    "Changes",
                    "Pin",
                    "Pin globally",
                    "Archive",
                ], labels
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
                destination = option(choices, directories[2].name)
                (repo / "wip.txt").write_text("local edits")
                run("moved", move + [tap(destination, 2.5)], live=active, at=4.6)
                assert request("session/" + session["id"])["data"]["location"]["directory"] == str(
                    directories[2]
                )
                assert (repo / "wip.txt").read_text() == "local edits" and not (
                    directories[2] / "wip.txt"
                ).exists()
                run("fork", actions + [tap("popup-item-fork", 2), key("Enter", 2.8)], live=active, at=4.6)
                assert any(
                    row.get("fork", {}).get("sessionID") == session["id"]
                    for row in request("session?limit=20")["data"]
                )
                archive = actions + [tap("popup-item-archive", 2)]
                archived = run("archive", archive, live=active)
                assert request("session/" + session["id"])["data"]["time"].get("archived")
                assert "title-" + target["id"] + ":" + target["title"] in archived
                run(
                    "undo",
                    archive + [tap("toast-action-0", 3.4)],
                    live=(url, target["id"]),
                    at=4.7,
                )
                assert not request("session/" + target["id"])["data"]["time"].get("archived")
                last = request(
                    "session", {"title": "Last in folder", "location": {"directory": str(directories[1])}}
                )["data"]
                draft = run("archive-last", archive, live=(url, last["id"]))
                assert request("session/" + last["id"])["data"]["time"].get("archived")
                assert "location-pickers" in draft and "loom-session-" + last["id"] not in draft
                assert any(
                    e.get("text") == "feat/refunds" and e["rect"][0] > 250
                    for e in json.loads((out / "archive-last/tree.json").read_text())["elements"]
                )
                # Archiving the open session outside Loom follows the same setting.
                pair = [
                    request("session", {"title": title, "location": {"directory": str(directories[1])}})["data"]
                    for title in ("Next in folder", "Archived elsewhere")
                ]

                def elsewhere():
                    Event().wait(4)
                    request("session/" + pair[1]["id"], {"archived": True}, "PATCH")

                with ThreadPoolExecutor(max_workers=1) as pool:
                    change = pool.submit(elsewhere)
                    followed = run("archive-elsewhere", live=(url, pair[1]["id"]), at=7, exact=True)
                    change.result()
                assert followed["title-button"]["label"] == "Next in folder"
                assert "loom-session-" + pair[1]["id"] not in followed
                # Desktop shows the tab beside the archived one, "Second tab", before Loom hears of the archive.
                tabs = [
                    request("session", {"title": title, "location": {"directory": str(directories[1])}})["data"]
                    for title in ("First tab", "Second tab", "Third tab")
                ]
                visits = [
                    tap("loom-session-" + tabs[i]["id"], t) for i, t in ((1, 1.6), (2, 2.4), (0, 3.2))
                ]
                previous = run(
                    "archive-tabs",
                    visits
                    + [
                        tap("loom-filter-options", 4, secondary=True),
                        tap("popup-item-session", 4.5),
                        tap("popup-item-archive", 5),
                    ],
                    live=(url, tabs[0]["id"]),
                    at=7,
                    exact=True,
                )
                assert request("session/" + tabs[0]["id"])["data"]["time"].get("archived")
                assert previous["title-button"]["label"] == "Third tab"
                return
            if args.cold:
                session = request("session", {"title": "Checkout", "location": {"directory": str(repo)}})[
                    "data"
                ]
                events = (
                    [key("e", 0.65, cmd=True, shift=True), tap("loom-popup-prs", 1.05)]
                    if args.cold not in ("panel", "both")
                    else [tap("loom-filter-options", 0.65, secondary=True), tap("popup-item-prs", 1.05)]
                )
                # The panel must choose Sprint on its own, even during registration.
                if args.cold not in ("panel", "both"):
                    events.append(tap("loom-popup-source-sprint", 1.65))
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
                        args.cold,
                        events,
                        live=(url, session["id"]),
                        at=7.5 if args.cold == "reopen" else 6.4,
                        exact=True,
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
            assert (
                "feat/storefront" in texts
                and result["loom-changes-" + str(out / "storefront")]["label"] == "1 changed file · Changes"
            ), texts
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
                    assert branch in info and (
                        result.get("loom-changes-" + str(directory), {}).get("label") == "1 changed file · Changes"
                    ) == (directory != repo), info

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

            with ThreadPoolExecutor(max_workers=2) as executor:
                write = executor.submit(change_other_folder)
                second_window = executor.submit(
                    run,
                    "other-window",
                    menu("side") + [tap("loom-filter", 1.25), {"type": "type", "t": 1.45, "text": "refunds"}],
                    live=(url, sessions[2]["id"]),
                    at=7,
                    exact=True,
                )
                run("event", menu("side"), live=(url, sessions[0]["id"]), at=7, exact=True)
                write.result()
                second_window.result()
            from lifecycle import check_windows, disconnect

            check_windows(out, sessions)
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
            disconnect(out, run, menu, tap, url, sessions[0], proc)
        finally:
            if args.moves or args.activity or args.git or args.recovery:
                provider.shutdown()
                provider.server_close()
            proc.terminate()
            proc.wait(timeout=10)


with desktop_workspace(args.keep_captures) as out:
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
    if args.activity and not args.cli:
        from activity import check_activity

        check_activity(out, running_scene, tap, key, menu, MANIFEST.parent)
    elif args.sidebar and not args.cli:
        from sidebar import check_sidebar

        check_sidebar(out, run, tap, key, menu, MANIFEST.parent)
        from scroll import check_scroll

        check_scroll(out, run, tap, key, MANIFEST.parent, fixture)
    elif args.settings:
        from settings import check_settings

        check_settings(out, run, tap, key)
    elif args.linear:
        from linear import check_linear

        check_linear(out, run, tap, key, menu, MANIFEST.parent)
    elif args.groups and not args.cli:
        from groups import check_groups

        check_groups(out, run, tap, key, menu)
    elif args.aliases:
        check_aliases()
    elif args.stress:
        check_stress()
    elif not live_case and not args.sidebar and not args.groups and not args.activity:
        check_layout()
    if args.cli:
        check_live(args.cli.resolve())
