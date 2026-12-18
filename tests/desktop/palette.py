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
    assert "loom-popup-actions" in match and "loom-hide-hints" in match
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
