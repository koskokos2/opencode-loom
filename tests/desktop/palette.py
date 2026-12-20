"""Exercise the native Sessions entry, combined filters and command dispatch."""


def check_palette(run, tap, key):
    title = "plugin-titlebar-opencode-worktree-sidebar.sessions"
    start = [tap(title, 0.45)]

    def query(name, text, *actions):
        events = start + [{"type": "type", "text": text, "t": 0.9}, *actions]
        return run(name, events, width=680)

    match = query("palette-title", "repo:harbor retry")
    sessions = [v["label"] for k, v in match.items() if k and k.startswith("loom-popup-session-")]
    assert len(sessions) == 1 and "Retry uploads" in sessions[0]
    assert "loom-popup-actions" not in match and "loom-hide-hints" in match
    assert (
        match["loom-popup-filter"]["rect"]
        == query("palette-geometry", "repo:missing")["loom-popup-filter"]["rect"]
    )
    clear = query("palette-clear", "repo:harbor retry", key("Escape", 1.55))
    assert "loom-popup-rows" in clear and "loom-palette" not in clear and clear["input"]["focused"]
    closed = query("palette-close", "retry", key("Escape", 1.5), key("Escape", 1.95))
    assert "loom-popup-filter" not in closed
    empty = query("palette-empty", "repo:missing is:waiting", key("Enter", 1.5))
    assert "loom-popup-filter" in empty and "loom-palette" not in empty
    command = query("palette-command", "> inbox", key("Enter", 1.45))
    assert "loom-choice-filter" in command and "loom-palette" not in command
    changed = query(
        "palette-replace",
        "retry",
        key("a", 1.15, cmd=True),
        {"type": "type", "text": "> history", "t": 1.25},
        key("Enter", 1.65),
    )
    assert "loom-history-filter" in changed and "loom-palette" not in changed
    history = query("palette-history", "retry", key("Enter", 1.5, alt=True))
    assert "loom-history-filter" in history and history["input"]["text"] == "retry"
    titles = query("palette-titles", "retry", tap("loom-history-toggle", 1.5), key("Enter", 2, alt=True))
    assert "loom-popup-filter" in titles and titles["input"]["text"] == "retry"
    assert "loom-tabs" not in query("palette-toggle", "retry", key("e", 1.45, cmd=True, shift=True))
    selected = query(
        "palette-find", "retry", key("f", 1.4, cmd=True), {"type": "type", "t": 1.65, "text": "cache"}
    )
    assert selected["input"]["text"] == "cache"
    tabs = query("palette-tabs", "retry", key(".", 1.45, cmd=True, shift=True))
    assert "popup-item-active" in tabs
    check_shortcuts(run, tap, key)


def check_shortcuts(run, tap, key):
    def toggle(t):
        return key("e", t, cmd=True, shift=True)

    def text(s, t):
        return {"type": "type", "text": s, "t": t, "every": 0.01}

    draft = [tap("prompt", 0.4), text("Keep this draft", 0.6), key("Tab", 1, shift=True)]
    for name, close in [("escape", key("Escape", 1.65)), ("close", key("w", 1.65, cmd=True))]:
        result = run("composer-" + name, draft + [close])
        assert "loom-tabs" not in result and result["prompt"]["focused"]
        assert result["prompt"]["text"] == "Keep this draft"
    native = run("native-dialog", [key("f", 0.4, cmd=True, shift=True), toggle(0.95)])
    assert "switcher-input" in native and "loom-tabs" not in native
    menu = run("open-menu", [tap("loom-filter-options", 0.4, secondary=True), toggle(0.95)])
    assert "popup-item-refresh" in menu and "loom-tabs" not in menu
    sidebar = run(
        "editor-return", [tap("loom-filter", 0.4), text("retry", 0.7), toggle(1.2), key("Escape", 1.9)]
    )
    assert sidebar["input"]["focused"] and sidebar["input"]["text"] == "retry"
    transferred = run(
        "sidebar-history", [tap("loom-filter", 0.4), text("retry", 0.7), key("Enter", 1.2, alt=True)]
    )
    assert "loom-history-filter" in transferred and transferred["input"]["text"] == "retry"
    rapid = run(
        "cycle-fast", [toggle(0.4), *[key("Tab", 1 + i * 0.05) for i in range(4)], text("cache", 1.5)]
    )
    assert "loom-history-filter" in rapid and rapid["input"]["text"] == "cache"
    dismissed = [toggle(0.4), tap("loom-hide-hints", 0.9), key("Escape", 1.35), toggle(1.75)]
    repeated = [
        e
        for i in range(3)
        for e in [toggle(0.4 + i * 1.1), key("1", 0.83 + i * 1.1, cmd=True), key("Escape", 1.18 + i * 1.1)]
    ] + [toggle(4)]
    for name, events in [("hide-hints", dismissed), ("hints-auto", repeated)]:
        hidden = run(name, events)
        assert "loom-tabs" in hidden and "loom-hide-hints" not in hidden
    remap = [
        key(",", 0.4, cmd=True),
        tap("settings-nav-shortcuts", 0.95),
        tap("settings-shortcuts-search-input", 1.5),
        text("Loom: Sessions", 1.8),
        tap("shortcut-button-opencode-worktree-sidebar.toggle", 2.35),
        key("j", 2.85, cmd=True, alt=True, shift=True),
        tap("settings-back", 3.5),
    ]
    assert "loom-tabs" not in run("old-binding", remap + [toggle(4.15)])
    assert "loom-tabs" in run("new-binding", remap + [key("j", 4.15, cmd=True, alt=True, shift=True)])
    check_composition(run, tap, key, toggle, remap)


def check_composition(run, tap, key, toggle, remap):
    def preedit(t, text):
        return {"type": "ime", "preedit": text, "t": t}

    def commit(t):
        return {"type": "ime", "commit": "仮名", "t": t}

    for target in ["prompt", "loom-filter", "loom-popup-filter"]:
        popup = target == "loom-popup-filter"
        start = [toggle(0.4) if popup else tap(target, 0.4), preedit(0.85, "かな")]
        events = start + [toggle(1.1), preedit(1.45, "仮名"), commit(1.8)]
        rows = run("ime-" + target, events)
        assert ("loom-tabs" in rows) == popup
        field = rows["prompt" if target == "prompt" else "input"]
        assert field["focused"] and field["text"] == "仮名"
        cancelled = run("ime-cancel-" + target, start + [preedit(1.2, ""), toggle(1.7)])
        assert ("loom-tabs" in cancelled) != popup

    for tab in ("active", "new", "prs", "messages"):
        events = [
            toggle(0.4),
            tap("loom-popup-" + tab, 0.85),
            preedit(1.2, "かな"),
            toggle(1.6),
            commit(2.1),
        ]
        rows = run("ime-" + tab, events)
        assert "loom-tabs" in rows and rows["input"]["focused"] and rows["input"]["text"] == "仮名"
        assert "loom-tabs" not in run("ime-close-" + tab, events + [toggle(2.55)])
        reopened = run("ime-reopen-" + tab, events + [key("w", 2.55, cmd=True), toggle(3.2)])
        assert "loom-tabs" in reopened and reopened["input"]["focused"]

    def custom(t):
        return key("j", t, cmd=True, alt=True, shift=True)

    start = remap + [tap("loom-filter", 4.3), preedit(4.7, "かな"), custom(5), commit(5.4)]
    stayed = run("ime-remap", start)
    assert "loom-tabs" not in stayed and stayed["input"]["text"] == "仮名"
    assert "loom-tabs" in run("ime-remap-finished", start + [custom(5.85)])
