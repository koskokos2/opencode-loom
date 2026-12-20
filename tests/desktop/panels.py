"""Exercise real session panels across routes and Desktop restarts."""

import json
from concurrent.futures import ThreadPoolExecutor

from geometry import resize
from installed import seed_stores
from sidebar import seeded


def check_panel_windows(out, run, tap, key, request, url, directories):
    def open_prs(query, expand):
        return [
            tap("loom-filter-options", 1.5, secondary=True),
            tap("popup-item-prs", 2.1),
            tap("loom-pr-search", 3.1),
            {"type": "type", "text": query, "t": 3.45, "every": 0.03},
            *([key("f", 4.4, cmd=True, alt=True)] if expand else []),
        ]

    def session(index):
        return request(
            "session", {"title": f"Window {index}", "location": {"directory": str(directories[index])}}
        )["data"]["id"]

    first, second = session(0), session(1)

    def window(name, active, events, at=6):
        return run(name, events, live=(url, active), writes=True, at=at)

    with ThreadPoolExecutor(max_workers=2) as pool:
        right = pool.submit(window, "narrow-panel", second, open_prs("beta", False))
        wide = window("wide-panel", first, open_prs("alpha", True))
        narrow = right.result()
    assert "loom-collapse" in wide and "loom-collapse" not in narrow
    for name, query in [("wide-panel", "alpha"), ("narrow-panel", "beta")]:
        rows = json.loads((out / name / "tree.json").read_text())["elements"]
        assert [
            row["text"] for row in rows if row.get("label") == "Search pull requests" and "text" in row
        ] == [query]
    settings = open_prs("alpha", True) + [key(",", 5.2, cmd=True)]
    opened = window("expanded-settings", first, settings, 7)
    assert "loom-collapse" in opened and "settings-nav-extensions" in opened
    disabled = window(
        "disable-after-expand",
        first,
        settings
        + [
            tap("loom-collapse", 6),
            tap("settings-nav-extensions", 6.6),
            tap("settings-extensions-tab-plugins", 7.2),
            tap("plugin-switch-opencode-worktree-sidebar", 8),
            key("Escape", 8.7),
            key("f", 9.3, cmd=True, shift=True),
        ],
        10,
    )
    assert "switcher-input" in disabled
    assert not any(k in disabled for k in ("loom-collapse", "loom-filter-options", "loom-pr-search"))


def check_panels(out, launch, tap, key, session, other, request):
    def elements(name):
        return json.loads((out / name / "tree.json").read_text())["elements"]

    def query(name):
        [field] = [e for e in elements(name) if e.get("label") == "Search pull requests" and "text" in e]
        return field["text"]

    def toggle(t):
        return key("f", t, cmd=True, alt=True)

    def open_prs(t):
        return [tap("loom-filter-options", t, secondary=True), tap("popup-item-prs", t + 0.45)]

    def type_text(t, text):
        return {"type": "type", "text": text, "t": t, "every": 0.04}

    def session_row(target):
        return "loom-session-" + target["id"]

    assert "plugin-trust-enable" in launch("discover")
    trusted = launch(
        "trust",
        [
            tap("plugin-trust-enable", 1.4),
            key(",", 2, cmd=True),
            tap("new-nav-mode-sessions", 2.6),
            key("Escape", 3.1),
        ],
    )
    assert "loom-filter-options" in trusted
    side = launch("panel", open_prs(1.45))
    [button] = [k for k, e in side.items() if e.get("label") == "Full width"]
    width = side["loom-pr-search"]["rect"][2]
    assert "loom-source-sprint" in side
    expanded = launch("expand", [tap(button, 1.8)])
    assert "loom-collapse" in expanded and expanded["loom-pr-search"]["rect"][2] > width + 200
    restarted = launch("expanded-restart")
    assert "loom-collapse" in restarted and "loom-pr-example/demo#17" in restarted
    collapsed = launch("escape", [key("Escape", 1.8)])
    assert "loom-collapse" not in collapsed and collapsed["loom-pr-search"]["rect"][2] == width
    first = [
        tap("loom-source-mine", 1.5),
        tap("loom-pr-search", 1.8),
        type_text(2, "alpha"),
        toggle(2.7),
        toggle(3.2),
    ]
    returned = launch("roundtrip", first)
    assert button in returned and query("roundtrip") == "alpha"
    assert "loom-collapse" not in returned and returned["loom-pr-search"]["rect"][2] == width
    assert session_row(other) in returned
    launch("saved-query")
    assert query("saved-query") == "alpha"
    switched = [tap(session_row(other), 3.8)] + open_prs(4.55)
    second = launch("second", switched, 6)
    assert "loom-pr-search" in second and query("second") == ""
    back = switched + [
        tap("loom-source-requested", 5.6),
        tap("loom-pr-search", 5.9),
        type_text(6.2, "beta"),
        tap(session_row(session), 6.9),
    ]
    original = launch("return", back, 8)
    assert "loom-pr-search" in original and query("return") == "alpha"
    assert "loom-collapse" not in original
    close = tap("side-tab-close-opencode-worktree-sidebar-prs", 1.8)
    closed = launch("closed", [close])
    assert button not in closed and "loom-pr-search" not in closed
    reopened = launch("reopened", open_prs(1.5))
    assert button in reopened and "loom-collapse" not in reopened
    assert query("reopened") == "alpha"
    draft = [
        tap("prompt", 1.4),
        type_text(1.8, "unsent"),
        toggle(2.5),
        resize(3, 70, 160),
        tap("loom-collapse", 3.9),
    ]
    normal = launch("resize", draft, 5)
    assert "loom-collapse" not in normal and normal["prompt"]["text"] == "unsent"
    assert query("resize") == "alpha"
    tiny = launch("tiny", [toggle(1.6), resize(2.3, 0, -540)], 4)
    assert "loom-collapse" not in tiny and button not in tiny
    # Desktop can keep the side pane mounted beyond the right edge.
    if "loom-pr-search" in tiny:
        assert tiny["loom-pr-search"]["rect"][0] >= 660
    assert tiny["prompt"]["focused"] and tiny["prompt"]["text"] == "unsent"
    check_ownership(out, launch, session, other)
    fresh = request("session", {"title": "Restore tabs", "location": session["location"]})["data"]
    check_tab_restore(out, launch, tap, key, fresh, other)


def check_tab_restore(out, launch, tap, key, session, other):
    # Start with a closed legacy session: two repositories share the same
    # number and the selected tab isn't first or last in the strip.
    ids = ["prs", "pr/example/demo/17", "changes/example/demo/17", "pr/example/second/17", "changes"]
    saved = {"session": session["id"], "ids": ids, "selected": ids[3]}
    # Seed before the first visit: an already-open panel takes precedence.
    seed_stores(out, launch, "strip", {"closedPanels": {"list": [saved]}})
    prefix = "side-tab-opencode-worktree-sidebar-"
    expected = [prefix + i.replace("/", "_") for i in ids]

    def verify(name, rows):
        actual = [k for k in rows if k and k.startswith(prefix)]
        assert actual == expected, actual
        assert [k for k in actual if rows[k].get("itemSelected")] == [expected[3]]
        assert "Second repository" in (out / name / "tree.json").read_text()
        assert rows["prompt"]["text"] == "unsent"
        if name != "restore-strip":
            assert "loom-threads-you" in rows

    for name, events in [
        ("restore-strip", [tap("prompt", 3), {"type": "type", "text": "unsent", "t": 3.4}]),
        ("restart-strip", [tap("loom-detail-threads", 3)]),
        ("restore-threads", []),
    ]:
        rows = launch(name, events, 6, active=session["id"])
        verify(name, rows)
    # Cmd+W closes the selected panel. Cmd+Option+W closes its whole session.
    row = "loom-session-" + session["id"]
    close = [tap("loom-session-" + other["id"], 2), tap(row, 3), key("w", 4.5, cmd=True, alt=True)]
    closed = launch("close-session", close, 6, active=session["id"])
    assert "title-" + other["id"] + ":" + other["title"] in closed
    assert expected[3] not in closed
    verify("reopen-session", launch("reopen-session", [], 6, active=session["id"]))


def check_ownership(out, launch, session, other):
    # Trigger host actions from a second task while the modal owns keyboard
    # focus. Keep the extra panel and timers in disposable GUI copies only.
    def probe(name, action):
        directory = seeded(out, out / "plugin/gui", name, {"expandedSessions": {"list": []}})
        init = directory / "init.js"
        script = """
        const {Layout,Tabs,Dialog}=ctx.services
        panels.register({id:"changes",title:"Example changes",render:()=>require("@opencode/ui").text("Panel content",{key:"probe-content"})},"Test")
        task.delay(.8,()=>Layout.OpenPanel("prs"))
        task.delay(1.3,()=>Layout.OpenPanel("changes"))
        task.delay(1.9,()=>panels.toggle())
        task.delay(2.6,()=>{if(Dialog.IsOpen("full-width")){ACTION}})
        """.replace("ACTION", action)
        init.write_text(init.read_text().replace("  installChanges(ctx, data, tree, panels)", script))
        return launch(name, at=4.2, plugin=directory)

    display = probe("two-tabs", "")
    assert "loom-collapse" in display and "loom-pr-search" not in display
    content = json.loads((out / "two-tabs/tree.json").read_text())["elements"]
    assert sum(e.get("text") == "Panel content" for e in content) == 1
    closed = probe("owner-closed", 'Layout.ClosePanel("changes")')
    assert "loom-collapse" not in closed and "loom-pr-search" in closed
    assert "side-tab-opencode-worktree-sidebar-changes" not in closed
    moved = probe("owner-switched", 'Tabs.Open({server:"local",sessionId:' + json.dumps(other["id"]) + "})")
    assert "loom-collapse" not in moved
    assert "title-" + other["id"] + ":" + other["title"] in moved
    assert "title-" + session["id"] + ":" + session["title"] not in moved
