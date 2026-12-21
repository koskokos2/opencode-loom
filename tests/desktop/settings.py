"""Desktop settings in a disposable profile."""

import json
from pathlib import Path

from sidebar import elements, seeded


def check_editor(out, run, tap, key, gui, folder):
    for preferred in ("auto", "example", "missing", "none"):
        name = "editor-" + preferred
        plugin = seeded(out, gui, name, {"openIn": {"app": preferred}, "sidebar-layout": "sessions"})
        module = plugin / "open-folder.js"
        source = module.read_text()
        marker = "const { Dialog, Toast, System, Workspace, Store } = ctx.services"
        assert source.count(marker) == 1
        module.write_text(
            source.replace(
                marker,
                """
          const { Dialog, Toast, Store } = ctx.services
          const Workspace = {
            OpenInApps: () => [{id:"example",name:"Test editor"}],
            OpenIn: (id, directory) => Dialog.AlertAsync({title:id,body:directory})
          }
          const System = { CopyText: () => { throw Error("Unexpected copy") } }
        """,
            )
        )
        context = [{**tap("loom-dir-" + folder, 0.6), "type": "secondary-click"}]
        if preferred == "none":
            rows = run(name, context, "sessions", plugin=plugin)
            assert "popup-item-reveal" in rows and "popup-item-open-in" not in rows
            continue
        events = context + [tap("popup-item-open-in", 1.1)]
        if preferred != "example":
            chooser = run(name + "-chooser", events, "sessions", plugin=plugin)
            assert chooser["plugin-prompt-opt-0"]["label"] == "Test editor"
            events.append(key("Enter", 1.65))
        opened = run(name, events, "sessions", plugin=plugin)
        assert opened["plugin-prompt-card"]["label"] == "example"
        assert any(e.get("text") == folder for e in elements(out, name))


def check_settings(out, run, tap, key):
    settings = [
        key(",", 0.4, cmd=True),
        tap("settings-nav-extensions", 0.9),
        tap("settings-extensions-tab-plugins", 1.4),
    ]
    rows = run("settings", settings, "sessions")
    assert "plugin-switch-opencode-worktree-sidebar" in rows
    folder = next(k.removeprefix("loom-dir-") for k in rows if k and k.startswith("loom-dir-"))
    gui = Path(__file__).resolve().parents[2] / "gui"
    check_editor(out, run, tap, key, gui, folder)
    plugin = seeded(out, gui, "hidden-settings", {"folders": {"hidden": [folder]}})
    hidden = run("hidden-settings", settings, "sessions", height=3600, plugin=plugin)
    assert "loom-dir-" + folder not in hidden
    assert "setting-plugin-opencode-worktree-sidebar-popup-shortcut" in hidden
    assert "setting-plugin-opencode-worktree-sidebar-hidden-folders" in hidden
    control = "js:opencode-worktree-sidebar:setting:"
    assert hidden[control + "popup-shortcut"]["text"].endswith("E")
    restore = settings + [tap(control + "hidden-folders", 2.1), key("ArrowDown", 2.5), key("Enter", 2.9)]
    shown = run("restored-folder", restore, "sessions", height=3600, plugin=plugin)
    assert "loom-dir-" + folder in shown
    assert shown[control + "hidden-folders"]["text"] == "None"

    def search(text):
        return [
            key(",", 0.4, cmd=True),
            tap("settings-search-input", 0.9),
            {"type": "type", "text": text, "t": 1.25, "every": 0.02},
        ]

    run("search", search("Agent prompts"), "sessions")
    assert any(e.get("text") == "Agent prompts" for e in elements(out, "search"))

    def view(name, setting, events=()):
        button = "js:opencode-worktree-sidebar:setting:" + setting
        return run(name, settings + [tap(button, 2.1), *events], "sessions", height=2200)

    assert "loom-prompt-text" in view("prompts", "agent-prompts")
    custom = "Explain the smallest example."
    edit = [
        tap("loom-prompt-text", 2.8),
        key("a", 3, cmd=True),
        {"type": "type", "text": custom, "every": 0.018, "t": 3.2},
        tap("loom-prompt-save", 4.2),
        tap("js:opencode-worktree-sidebar:setting:agent-prompts", 5),
    ]
    view("saved", "agent-prompts", edit)
    view(
        "reset",
        "agent-prompts",
        edit
        + [
            tap("loom-prompt-reset", 5.7),
            tap("loom-prompt-save", 6.2),
            key("Enter", 6.8),
            tap("js:opencode-worktree-sidebar:setting:agent-prompts", 7.5),
        ],
    )

    def instruction(name):
        return next(
            e["text"]
            for e in elements(out, name)
            if "loom-prompt-text" in e["path"] and e.get("key") == "input"
        )

    assert instruction("saved") == custom
    assert instruction("reset") == instruction("prompts") != custom
    # Deliver another window's change while the editor is open. Simulate
    # storage rejection separately, only in these disposable module copies.
    for name in ["conflict", "unavailable"]:
        copy = seeded(out, gui, name, {})
        module = copy / "prompt-settings.js"
        code = module.read_text()
        if name == "conflict":
            marker = 'Dialog.Open("agent-prompts")'
            injected = (
                marker
                + """
            task.delay(1.6,()=>prompts.Set({list:[{key,text:"Other window"}]}))
            """
            )
        else:
            marker = "prompts.Set({ list: updatePrompt(prompts.Get().list, key, editor.Text()) })"
            injected = 'throw Error("Storage unavailable")'
        assert code.count(marker) == 1
        module.write_text(code.replace(marker, injected))
        run(
            name,
            settings + [tap(control + "agent-prompts", 2.1), *edit[:-1]],
            "sessions",
            height=2200,
            plugin=copy,
        )
        assert instruction(name) == custom
        expected = "changed in another window" if name == "conflict" else "Storage unavailable"
        assert expected in (out / name / "tree.json").read_text()
    assert "loom-diagnostics-output" in view(
        "diagnostics", "diagnostics", [tap("loom-diagnostics-refresh", 2.9)]
    )
    report = "\n".join(
        e.get("text", "") for e in elements(out, "diagnostics") if "loom-diagnostics-output" in e["path"]
    )
    assert "Active requests:" in report and "/" not in report.replace(" / ", "") and custom not in report
    for label in (
        "Last completed fetch",
        "Last successful PR read",
        "GitHub API remaining / limit",
        "Worktree sidebar",
        "OpenCode Desktop",
        "Plugin SDK: 2.6.4",
    ):
        assert label in report, report
    view("notes", "changelog")
    assert any(e.get("text", "").startswith("202") for e in elements(out, "notes"))


def check_retention(out, launch, request, repo, session):
    ids = [
        request("session", {"title": f"Tab {i}", "location": {"directory": str(repo)}})["data"]["id"]
        for i in range(48)
    ]
    plugin = seeded(out, out / "plugin/gui", "retention", {"pins": {"local": [ids[0]], "global": []}})
    init = plugin / "init.js"
    script = (
        f"const ids = {json.dumps(ids)}\n"
        + """
    const {Tabs,Composer,Dialog}=ctx.services
    const open = (sessionId,focus=true)=>Tabs.Open({server:"local",sessionId,focus})
    task.delay(1.2,()=>{for(const id of ids)open(id,false)})
    task.delay(2.5,()=>Composer.SetText("temporary"))
    task.delay(3.2,()=>Composer.SetText(""))
    task.delay(4,()=>open(ids[0]))
    task.delay(5,()=>Composer.SetText("temporary"))
    task.delay(5.7,()=>Composer.SetText(""))
    task.delay(6.5,()=>open(ids[1]))
    task.delay(7.5,()=>Composer.SetText("keep this draft"))
    task.delay(8.2,()=>open(ids[2]))
    let attached=false, draft=false, kept=false
    task.delay(9.2,()=>Composer.SetText("clear before attaching"))
    task.delay(9.9,()=>Composer.SetText(""))
    task.delay(10.5,()=>{attached=!!Composer.AttachNote({text:"Unsent note",title:"Draft note"})})
    task.delay(11.5,()=>open(ids[1]))
    task.delay(12.8,()=>{
      draft=Composer.Text()==="keep this draft"
      kept=Tabs.List().some(t=>t.sessionId===ids[2])
      if(kept)open(ids[2])
    })
    ctx.AddDialog({id:"probe",title:"Tab inventory",render:()=>require("@opencode/ui").text(JSON.stringify({
      attached,draft,kept,note:!Composer.Text()&&!Composer.IsEmpty(),remaining:Tabs.List().map(t=>t.sessionId)
    }))})
    task.delay(14,()=>Dialog.Open("probe"))
    """
    )
    init.write_text(init.read_text().replace("const data =", "{\n" + script + "\n}\nconst data ="))
    rows = launch("retention", at=15, plugin=plugin)
    state = json.loads(rows["js:opencode-worktree-sidebar:dialog:probe"]["text"])
    assert state["draft"] and state["attached"]
    remaining = state["remaining"]
    assert session["id"] not in remaining, len(remaining)
    assert state["kept"] and state["note"] and ids[2] in remaining, "Lost an attachment-only draft"
    assert sorted(remaining) == sorted(ids)
