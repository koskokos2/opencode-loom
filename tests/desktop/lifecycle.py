"""Check navigation after a skipped load, disabling a focused plugin and two reloads."""

import shutil
from concurrent.futures import ThreadPoolExecutor
from threading import Event

from sidebar import elements, seeded, titles


def check_lifecycle(out, run, tap, key, gui):
    for name, source in [
        ("no-manifest", gui / "init.js"),
        ("legacy", gui.parent / "dist/gui-experimental.cjs"),
    ]:
        folder = out / ("plugin-" + name)
        folder.mkdir()
        shutil.copy(source, folder / source.name)
        rows = run(name, [tap("nav-search", 0.7)], "sessions", plugin=folder)
        assert "switcher-input" in rows and "loom-filter" not in rows

    plugin = seeded(out, gui, "lifecycle", {"sidebar-layout": "sessions"})
    switch = "plugin-switch-opencode-worktree-sidebar"
    reload_key = "plugin-reload-opencode-worktree-sidebar"
    settings = [
        key(",", 0.4, cmd=True),
        tap("settings-nav-extensions", 0.9),
        tap("settings-extensions-tab-plugins", 1.35),
        tap("loom-filter", 1.9),
        {"type": "type", "t": 2.1, "text": "retry"},
    ]

    def check(name, events, **kwargs):
        return run(name, settings + events, "sessions", plugin=plugin, **kwargs)

    focused = check("settings-focused", [])
    assert switch in focused and len(titles(focused)) == 1
    assert any(e["focused"] and "loom-filter/" in e["path"] for e in elements(out, "settings-focused"))
    disabled = check("switch-off", [tap(switch, 2.5), key("Escape", 3.05), tap("nav-search", 3.45)])
    assert "switcher-input" in disabled and "loom-next" not in disabled and "loom-filter" not in disabled
    search = [key("s", 4.35, cmd=True, alt=True), {"type": "type", "t": 4.7, "text": "tile cache"}]
    for name, target, count in [("switch-on", switch, 0), ("reload", reload_key, 2)]:
        rows = check(name, [tap(target, 2.5), tap(target, 3.2), key("Escape", 3.8)] + search, reloads=count)
        assert titles(rows) == ["Explain the tile cache eviction policy"]
        assert "switcher-input" not in rows and rows["nav-search"]["rect"][1] > 800
        keys = [e.get("key") for e in elements(out, name)]
        for control in ["loom-filter", "loom-filter-options", "loom-next", "loom-prev"]:
            assert keys.count(control) == 1


def check_windows(out, sessions):
    # Two simultaneous Desktop processes on one server have independent
    # queries and routes. Both must see the same stage in a third checkout.
    for name, active in [("event", sessions[0]), ("other-window", sessions[2])]:
        rows = elements(out, name)
        assert any(e.get("text") == active["title"] and e["rect"][0] > 250 for e in rows)
        assert sum(e.get("label") == "2 changed files · Changes" and "loom-rows" in e["path"] for e in rows) == 1
        shown = [e["label"] for e in rows if e.get("key", "").startswith("loom-session-")]
        expected = [s["title"] for s in sessions if name == "event" or "refunds" in s["title"]]
        assert sorted(shown) == sorted(expected), shown


def disconnect(out, run, menu, tap, url, session, proc):
    # Only stop the CLI child launched by this harness. The captured tree
    # should still be searchable after its loopback connection goes away.
    def stop():
        Event().wait(2.8)
        proc.terminate()
        proc.wait(timeout=10)

    with ThreadPoolExecutor(max_workers=1) as executor:
        shutdown = executor.submit(stop)
        rows = run(
            "disconnected",
            menu("side") + [tap("loom-filter", 4.1), {"type": "type", "t": 4.4, "text": session["title"]}],
            live=(url, session["id"]),
            at=5.5,
            exact=True,
        )
        shutdown.result()
    assert titles(rows) == [session["title"]]
    content = elements(out, "disconnected")
    assert any("reach this server" in e.get("text", "") for e in content)
    assert sum(e.get("key") == "loom-filter" for e in content) == 1
