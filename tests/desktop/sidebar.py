"""Exercise focus, search and selection with the Desktop offscreen harness."""

import json
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from urllib.parse import quote


def seeded(out, gui, name, values):
    plugin = out / ("plugin-" + name)
    shutil.copytree(gui, plugin)
    init = plugin / "init.js"
    setup = "".join(f'ctx.services.Store.Value("{k}",{{}}).Set({json.dumps(v)})\n' for k, v in values.items())
    init.write_text(init.read_text().replace("const data =", setup + "const data ="))
    return plugin


def instrument_changes(plugin, script, *, replace=False):
    init = plugin / "init.js"
    code = init.read_text()
    call = next(line for line in code.splitlines() if "= installChanges(" in line)
    stub = "  const changes = { observePr() {} }\n"
    init.write_text(code.replace(call, stub + script if replace else call + "\n" + script, 1))


def option(rows, label):
    """The key of a row in a Desktop choice dialog."""
    return next(
        k for k, row in rows.items() if k and k.startswith("plugin-prompt-opt-") and row["label"] == label
    )


def titles(rows):
    return [row["label"] for k, row in rows.items() if k and k.startswith("loom-session-")]


def elements(out, name):
    return json.loads((out / name / "tree.json").read_text())["elements"]


def check_filters(out, run, tap, key):
    start = [tap("loom-filter-options", 0.45)]
    enable = start + [tap("loom-filter-age-0", 0.9)]
    ignore = enable + [tap("loom-filter-ahead", 1.3), tap("loom-filter-changes", 1.7)]
    for theme, events in [("dark", start), ("light", ignore)]:
        name = "filter-" + theme
        rows = run(name, events, "sessions", scale=2, scheme=theme)
        nodes = elements(out, name)
        panel = next(e for e in nodes if e["path"].endswith(":popover:sidebar-filter"))
        x, y, w, h = panel["rect"]
        left, top, width, height = rows["loom-filter-options"]["rect"]
        # Frozen panel: 224 points of content, four of padding, one of border.
        assert w == 234 and 260 <= h <= 266 and x <= left < left + width <= x + w
        assert 3 <= y - top - height <= 6
        assert "popup-item-options" not in rows and "popup-item-searches" not in rows
        assert int(rows["loom-count-idle"]["text"]) > 0
        for option in ["idle", "folders", "changes", "ahead"]:
            row = rows["loom-filter-" + option]
            assert row["role"] == "checkbox" and row["rect"][2:] == [224, 28]
            assert row["label"].endswith(", checked" if events == ignore else ", unchecked")
            box = next(
                e for e in nodes if e["path"].startswith(row["path"] + "/") and e["rect"][2:] == [16, 16]
            )
            assert box["rect"][0] + 16 == x + w - 11
        for days in (0, 1, 3, 7, 14, 21, 30):
            chip = rows[f"loom-filter-age-{days}"]
            assert chip["role"] == "radio" and chip["rect"][3] == 20
        assert ("loom-filter-reset" in rows) == (events == ignore)
        if events == ignore:
            assert any(e.get("text") == "Ungrouped, with no shown sessions or open PR" for e in nodes)
            assert int(rows["loom-count-folders"]["text"]) > 0

    reset = run("filter-reset", ignore + [tap("loom-filter-reset", 2.1)], "sessions")
    assert "loom-filter-reset" not in reset and reset["loom-filter-idle"]["label"].endswith(", unchecked")
    choice = run("filter-age", start + [tap("loom-filter-age-21", 0.9)], "sessions")
    assert choice["loom-filter-idle"]["label"].endswith(", checked")
    # The panel opens with its first filter focused.
    keyboard = start + [key("ArrowDown", 1), key("Enter", 1.2)]
    assert "loom-filter-reset" in run("filter-keys", keyboard, "sessions")
    closed = run("filter-escape", enable + [key("Escape", 1.3)], "sessions")
    assert "loom-filter-idle" not in closed and closed["loom-filter-options"]["focused"]
    assert "loom-filter-idle" not in run(
        "filter-outside", start + [{"type": "tap", "x": 700, "y": 420, "t": 1}]
    )


def check_focus(out, run, tap, key, menu, gui):
    # The host's settled scene can clear background activity. Count the actual
    # strip, create and archive buttons plus the roving selection.
    fitted = menu("sessions")
    buttons = ("loom-jump-", "loom-only-", "loom-add-", "loom-archive-", "loom-close-draft-")
    count = 2 + sum(bool(k and k.startswith(buttons)) for k in run("focus-start", fitted, "sessions"))
    forward = fitted + [key("Tab", 1.1 + i * 0.06) for i in range(count)]
    assert run("forward", forward, "sessions")["location-trigger"]["focused"]
    back = forward + [key("Tab", 3.65, shift=True)]
    previous = run("back", back, "sessions")
    assert previous["loom-filter-options"]["focused"]
    assert "loom-filter-idle" in run("keyboard-menu", back + [key("Enter", 4.15)], "sessions")
    assert "popup-item-searches" in run("keyboard-actions", back + [key("Enter", 4.15, alt=True)], "sessions")
    missing = seeded(out, gui, "missing-focus", {})
    layout = missing / "layout.js"
    original = layout.read_text()
    assert 'Layout.Focus("main-content")' in original
    layout.write_text(original.replace('Layout.Focus("main-content")', 'Layout.Focus("missing-target")'))
    fallback = run("missing-target", forward, "sessions", plugin=missing)
    assert fallback["loom-filter-options"]["focused"]
    again = run("missing-tab", forward + [key("Tab", 3.65)], "sessions", plugin=missing)
    assert any(k and k.startswith("loom-") and row["focused"] for k, row in again.items())
    draft = fitted + [
        tap("loom-filter-options", 1.12, secondary=True),
        tap("popup-item-new", 1.4),
        tap("loom-filter-options", 1.7, secondary=True),
        key("Escape", 1.9),
    ]
    draft_count = 2 + sum(bool(k and k.startswith(buttons)) for k in run("focus-draft", draft, "sessions"))
    draft += [key("Tab", 2.1 + i * 0.06) for i in range(draft_count)]
    assert run("draft-tab", draft, "sessions")["prompt"]["focused"]
    switcher = draft + [key("Tab", 4.65, shift=True)]
    assert "loom-popup-filter" in run("draft-reverse", switcher, "sessions")
    dismissed = run("draft-dismiss", switcher + [key("Escape", 5.15)], "sessions")
    assert "loom-popup-filter" not in dismissed and dismissed["prompt"]["focused"]

    plugins = out / "plugins"
    extra = plugins / "footer"
    extra.mkdir(parents=True)
    shutil.copytree(gui, plugins / "loom")
    (extra / "plugin.toml").write_text(
        'id = "test-footer"\nname = "Sample footer"\nversion = "0.1.0"\ncontract = "1.22"\n'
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
    assert run("footer-back", back, "sessions", plugin=plugins)["loom-filter-options"]["focused"]
    restored = run("footer-restore", fitted + [key("l", 1.5, cmd=True, alt=True)], "sessions", plugin=plugins)
    assert "loom-show" in restored
    _, y, _, h = restored[footer]["rect"]
    assert y > 0 and h > 0 and y + h <= 800


def check_close_draft(out, run, tap, key):
    from appearance import contrast

    initial = run("draft-start")
    plus = next(k for k in initial if k and k.startswith("loom-add-"))
    start = [tap(plus, 0.5)]
    for popup in (False, True):
        name = "draft-popup" if popup else "draft-sidebar"
        prefix = "loom-popup-" if popup else "loom-"
        events = start + ([key("e", 1.2, cmd=True, shift=True)] if popup else [])
        rows = run(name, events)
        close = next(k for k in rows if k and k.startswith(prefix + "close-draft-"))
        assert rows[close]["label"].startswith("Close draft:")
        assert prefix + "archive-" + close.removeprefix(prefix + "close-draft-") not in rows
        # Draft IDs vary across launches. Hit the revealed button by position.
        x, y, w, h = rows[close]["rect"]
        point = {"x": x + w / 2, "y": y + h / 2}
        hover = {"type": "move", "t": 1.8, **point}
        run(name + "-hover", events + [hover])
        assert contrast(out / (name + "-hover"), rows[close]["rect"]) > 30
        click = {"type": "tap", "t": 2.2, **point}
        closed = run(name + "-closed", events + [hover, click])
        assert not any(k and k.startswith(("loom-close-draft-", "loom-popup-close-draft-")) for k in closed)
        assert sorted(titles(closed)) == sorted(titles(initial))
        if not popup:
            typed = {"type": "type", "text": "Unsent note", "t": 1}
            filled = start + [typed, hover, click]
            assert "Unsent note" not in run("draft-with-text-closed", filled)["prompt"]["text"]
            reopen = filled + [key("t", 2.7, cmd=True, shift=True)]
            assert run("draft-reopen", reopen)["prompt"]["text"] == typed["text"]


def check_draft_focus(out, run, tap, key):
    """Closing the draft on screen from Sessions must not hand the keyboard to the composer behind it."""
    rows = run("focus-start")
    first, second = [k for k in rows if k and k.startswith("loom-add-")][:2]
    note = "Unsent note"
    drafts = [
        tap(first, 0.5),
        {"type": "type", "text": note, "t": 0.9},
        tap(second, 1.5),
        key("e", 2, cmd=True, shift=True),
    ]
    shown = run("focus-drafts", drafts, fixture_at=2.8)
    closes = [k for k in shown if k and k.startswith("loom-popup-close-draft-")]
    assert len(closes) == 2
    [active] = [k for k in closes if shown[k.replace("close-draft", "session")].get("itemSelected")]
    x, y, w, h = shown[active]["rect"]
    point = {"x": x + w / 2, "y": y + h / 2}
    close = drafts + [{"type": "move", "t": 2.7, **point}, {"type": "tap", "t": 3, **point}]
    search = close + [{"type": "type", "text": "zebra", "t": 3.5}]
    typed = run("focus-typed", search, fixture_at=4.2)
    assert typed["prompt"]["text"] == note, typed["prompt"]["text"]
    assert "zebra" in [e.get("text") for e in elements(out, "focus-typed")]
    # Nothing matches, so Enter can only do something if it reaches the composer.
    entered = run("focus-enter", search + [key("Enter", 4)], fixture_at=4.8)
    assert entered["prompt"]["text"] == note and "loom-popup-active" in entered


def check_sidebar(out, run, tap, key, menu, gui):
    check_close_draft(out, run, tap, key)
    check_draft_focus(out, run, tap, key)
    search = [key("s", 1.35, cmd=True, alt=True), {"type": "type", "t": 1.7, "text": "Retry uploads"}]
    for name, events, mode, width in [
        ("fitted", menu("sessions"), "sessions", 1200),
        ("coexist", [], "vertical", 1200),
        ("right", [key("r", cmd=True, alt=True)], "horizontal", 1200),
        ("native", [key("l", cmd=True, alt=True)], "vertical", 1200),
        ("narrow", [], "vertical", 680),
        ("top", [], "horizontal", 1200),
        ("collapsed", [key("b", cmd=True, shift=True)], "vertical", 1200),
        (
            "reopened",
            [key("b", cmd=True, shift=True), key("b", 0.87, cmd=True, shift=True)],
            "vertical",
            1200,
        ),
        ("small-dock", [key("r", cmd=True, alt=True)], "horizontal", 899),
        ("short", [], "vertical", 1200),
    ]:
        rows = run(name, events + search, mode, width, height=350 if name == "short" else 800)
        if name in ("fitted", "coexist", "right", "reopened"):
            assert "switcher-input" not in rows and len(titles(rows)) == 1, titles(rows)
            assert "Retry uploads" in titles(rows)[0]
        else:
            assert rows["switcher-input"]["text"] == "Retry uploads"
    assert "switcher-input" in run(
        "native-bind", menu("sessions") + [key("f", 1.35, cmd=True, shift=True)], "sessions"
    )
    assert "switcher-input" in run(
        "menu-search",
        menu("sessions") + [tap("loom-filter-options", 1.25, secondary=True), tap("popup-item-search", 1.7)],
        "sessions",
    )
    again = run(
        "replace",
        menu("sessions")
        + search
        + [key("s", 2.4, cmd=True, alt=True), {"type": "type", "t": 2.75, "text": "tile cache"}],
        "sessions",
    )
    assert titles(again) == ["Explain the tile cache eviction policy"]
    matches = menu("sessions") + [tap("loom-filter", 1.25), {"type": "type", "t": 1.5, "text": "toolchain"}]
    results = titles(run("boundary-results", matches, "sessions"))
    assert len(results) > 1
    # The arrows also stop at folder rows, so stay clear of the one above the first session.
    for case, arrow, expected in [("first", None, results[0]), ("last", "ArrowDown", results[-1])]:
        steps = len(results) * 2 if arrow else 0
        keys = [key(arrow, 2 + i * 0.1) for i in range(steps)]
        opened = run("boundary-" + case, matches + keys + [key("Enter", 2.2 + steps * 0.1)], "sessions")
        assert any(k and k.startswith("title-") and v.get("text") == expected for k, v in opened.items())

    plugin = seeded(out, gui, "timer", {"sidebarSearchClear": {"after": "10s"}})
    start = menu("sessions") + [
        tap("loom-filter", 1.25),
        {"type": "type", "t": 1.5, "text": "Retry uploads"},
        key("Enter", 2),
    ]
    early = run("early", start + [key("Tab", 9)], "sessions", plugin=plugin)
    assert len(titles(early)) == 1
    late = run("late", start + [key("Tab", 13)], "sessions", plugin=plugin)
    assert len(titles(late)) > 1
    refocused = run(
        "refocused", start + [tap("loom-filter", 4), key("ArrowLeft", 13)], "sessions", plugin=plugin
    )
    assert len(titles(refocused)) == 1
    edited = run(
        "edited",
        start
        + [
            tap("loom-filter", 4),
            key("a", 4.3, cmd=True),
            {"type": "type", "t": 4.6, "text": "tile cache"},
            key("Tab", 13),
        ],
        "sessions",
        plugin=plugin,
    )
    assert titles(edited) == ["Explain the tile cache eviction policy"]
    switched = run(
        "switched",
        start
        + [
            key("e", 4, cmd=True, shift=True),
            {"type": "type", "t": 4.5, "text": "tile cache"},
            key("Enter", 5.2),
            key("Tab", 13),
        ],
        "sessions",
        plugin=plugin,
    )
    assert len(titles(switched)) > 1
    assert any(
        k and k.startswith("title-") and row.get("text") == "Explain the tile cache eviction policy"
        for k, row in switched.items()
    )

    # The newest group leads even when its members would sort last. Inside
    # each group both surfaces must follow the configured folder order.
    paths = {
        e["label"]: k.removeprefix("loom-dir-") for k, e in late.items() if k and k.startswith("loom-dir-")
    }
    source = [
        {
            "name": "Shared",
            "id": "pair",
            "members": [paths["atlas-cli"], paths["lumen"]],
            "created": 2,
            "color": "green",
        },
        {"name": "Earlier", "id": "other", "members": [paths["harbor"]], "created": 1, "color": "cyan"},
    ]
    for order, first in [("name", "atlas-cli"), ("recent", "lumen")]:
        plugin = seeded(out, gui, order, {"folderGroups": {"list": source}, "folderOrder": {"by": order}})
        rows = run(
            "groups-" + order,
            menu("sessions") + [key("e", 1.3, cmd=True, shift=True)],
            "sessions",
            plugin=plugin,
        )
        for prefix in ["loom-", "loom-popup-"]:
            members = [row["label"] for k, row in rows.items() if k and k.startswith(prefix + "dir-")]
            assert members[0] == first, members
            assert rows[prefix + "group-pair"]["rect"][1] < rows[prefix + "group-other"]["rect"][1]
        opened = run(
            "group-key-" + order,
            menu("sessions")
            + [
                tap("loom-filter", 1.25),
                {"type": "type", "t": 1.6, "text": "Shared"},
                key("Enter", 2.3, shift=True),
            ],
            "sessions",
            plugin=plugin,
        )
        assert any(
            k and k.startswith("title-") and row.get("text") == titles(opened)[0] for k, row in opened.items()
        )

    for fit, mode in [("sessions", "vertical"), ("side", "sessions")]:
        restore = menu(fit) + [key("l", 1.35, cmd=True, alt=True)]
        rows = run("wrong-" + fit, restore, mode)
        assert "loom-show" in rows and rows["sidebar-list"]["rect"][3] > 300
        assert 0 < rows["loom-show"]["rect"][1] < 800
        assert "loom-filter-options" not in rows
    for symbol, name in [("=", "in"), ("-", "out")]:
        zoomed = run(
            "zoom-" + name,
            menu("sessions") + [key(symbol, 1.25, cmd=True), key(symbol, 1.72, cmd=True)],
            "sessions",
        )
        height = zoomed["sidebar"]["rect"][3]
        assert height < 800 if name == "in" else height > 800
        assert height <= zoomed["nav-sessions-actions"]["rect"][1] <= height + 2
        assert zoomed["sidebar-list"]["rect"][3] == 0


def check_live_sidebar(out, run, tap, key, menu, gui, repo, env, git, url, request):
    nested = repo / "checkout"
    nested.mkdir()
    plain = out / "notes"
    plain.mkdir()

    def command(directory, *args):
        return subprocess.check_output(
            ["git", "-C", directory, *args], env=env, text=True, stderr=subprocess.PIPE
        ).strip()

    command(nested, "init", "-b", "inside")
    command(
        nested,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--allow-empty",
        "-m",
        "Nested",
    )
    detached = out / "refunds"
    command(detached, "switch", "--detach")
    head = command(detached, "rev-parse", "HEAD")[:8]
    removed = out / "notifications"
    git("worktree", "remove", "--force", str(removed))

    def create(folder, title):
        return request("session", {"title": title, "location": {"directory": str(folder)}})["data"]

    root = create(repo, "Root checkout")
    child = create(nested, "Nested checkout")
    loose = create(plain, "Notes")
    other = create(detached, "Detached work")
    assert root["projectID"] != child["projectID"]
    stale = {
        "projects": [
            {
                "id": root["projectID"],
                "canonical": str(repo),
                "name": "checkout",
                "directories": [str(repo), str(removed)],
            }
        ],
        "sessions": [
            {
                "id": child["id"],
                "title": "Stale row",
                "directory": str(removed),
                "updated": 1,
                "projectID": root["projectID"],
            }
        ],
        "git": [{"directory": str(detached), "branch": "obsolete"}],
        "prs": [],
    }
    plugin = seeded(out, gui, "stale", {"snapshot": stale})
    active = (url, root["id"])
    for name, source in [("cold", True), ("stale", plugin)]:
        rows = run(name, menu("side"), live=active, plugin=source, at=5)
        assert "loom-dir-" + str(removed) not in rows
        assert set(titles(rows)) == {s["title"] for s in (root, child, loose, other)}, titles(rows)
        for path, branch in [(nested, "inside"), (repo, "main"), (detached, head), (plain, None)]:
            prefix = "loom-dir-" + quote(str(path), safe="") + "/"
            labels = [e.get("text") for e in elements(out, name) if prefix in e["path"] and e.get("text")]
            assert path.name in labels and (branch in labels if branch else len(labels) == 1), labels
            assert "obsolete" not in labels
    routed = run("nested", menu("side") + [tap("loom-session-" + child["id"], 2.5)], live=active)
    assert "title-" + child["id"] + ":" + child["title"] in routed
    assert request("session/" + child["id"])["data"]["location"]["directory"] == str(nested)

    earlier = create(repo, "Shared earlier")
    create(repo, "Shared later")

    def reorder():
        Event().wait(3.4)
        return create(repo, "Shared newest")

    with ThreadPoolExecutor(max_workers=1) as executor:
        change = executor.submit(reorder)
        rows = run(
            "reorder",
            menu("side")
            + [
                tap("loom-filter", 1.55),
                {"type": "type", "text": "Shared", "t": 1.8},
                key("ArrowDown", 2.45),
                key("Enter", 5, shift=True),
            ],
            at=6,
            live=active,
            exact=True,
        )
        newest = change.result()
    assert titles(rows) == [newest["title"], "Shared later", earlier["title"]], titles(rows)
    assert "title-" + earlier["id"] + ":" + earlier["title"] in rows

    # Git changes after startup are absent from Desktop's saved inventory
    # until a refresh discovers them. Neither worktree has a session.
    replacement = out / "new-tree"
    old = out / "storefront"

    def replace():
        Event().wait(2.3)
        git("worktree", "remove", "--force", str(old))
        git("worktree", "add", "-b", "feat/new-tree", str(replacement))

    with ThreadPoolExecutor(max_workers=1) as executor:
        change = executor.submit(replace)
        rows = run(
            "discover-trees",
            menu("side") + [tap("loom-filter-options", 3.65, secondary=True), tap("popup-item-refresh", 4.1)],
            at=7,
            live=active,
            exact=True,
        )
        change.result()
    assert "loom-dir-" + str(old) not in rows
    assert "loom-dir-" + str(replacement) in rows
    assert any(
        e.get("text") == "feat/new-tree" and "loom-rows" in e["path"] for e in elements(out, "discover-trees")
    )
    from scroll import check_live_scroll

    check_live_scroll(out, run, tap, gui, detached, repo, create, request, url)
