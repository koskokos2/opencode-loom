"""Exercise real session panels across routes and Desktop restarts."""

import json

from geometry import resize
from sidebar import seeded


def check_panels(out, launch, tap, key, session, other):
    def elements(name):
        return json.loads((out / name / "tree.json").read_text())["elements"]

    def query(name):
        [field] = [e for e in elements(name) if e.get("label") == "Search pull requests" and "text" in e]
        return field["text"]

    def toggle(t):
        return key("f", t, cmd=True, alt=True)

    def open_prs(t):
        return [tap("loom-options", t), tap("popup-item-prs", t + 0.45)]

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
    assert "loom-options" in trusted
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
