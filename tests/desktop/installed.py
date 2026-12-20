"""Package-tier checks against a fresh, writable, isolated Desktop profile."""

import json
import shutil
import sqlite3
from contextlib import closing


def check_packed(out, launch, tap, key, config, restart, check_registration):
    assert config.resolve().is_relative_to(out)
    assert "plugin-trust-enable" in launch("packed-discovery")
    profile = out / "isolated-profile"
    before = out / "before-trust"
    shutil.copytree(profile, before, symlinks=True)
    deferred = launch("packed-later", [tap("plugin-trust-later", 1.5), key("f", 2.2, cmd=True, shift=True)])
    assert "switcher-input" in deferred and "loom-filter-options" not in deferred
    assert "loom-filter-options" not in launch("packed-deferred-restart")
    profile.rename(out / "deferred-profile")
    shutil.copytree(before, profile, symlinks=True)
    trust = [
        tap("plugin-trust-enable", 1.5),
        key(",", 2.2, cmd=True),
        tap("new-nav-mode-sessions", 2.8),
        key("Escape", 3.4),
    ]
    assert "loom-filter-options" in launch("packed-trust", trust, 5)
    fitted = launch(
        "packed-fit", [tap("loom-filter-options", 1.7, secondary=True), tap("popup-item-sessions", 2.3)]
    )
    assert "loom-next" in fitted
    backup = out / "saved-profile"
    shutil.copytree(profile, backup, symlinks=True)
    original = config.read_bytes()
    settings = json.loads(original)
    try:
        config.write_text(json.dumps({**settings, "plugins": settings["plugins"] * 2}))
        restart(True)
        launch("duplicate")
        elements = json.loads((out / "duplicate/tree.json").read_text())["elements"]
        assert sum(e.get("key") == "loom-filter-options" for e in elements) == 1
        config.write_text(json.dumps({**settings, "plugins": []}))
        restart(False)
        native = launch("unregistered", [key("f", 2, cmd=True, shift=True)])
        assert "switcher-input" in native and "loom-filter-options" not in native
        check_registration(False)
    finally:
        config.write_bytes(original)
    profile.rename(out / "after-removal")
    shutil.copytree(backup, profile, symlinks=True)
    restart(True)
    for name in ["rollback", "rollback-restart"]:
        rows = launch(name)
        assert "loom-next" in rows and "plugin-trust-enable" not in rows
        assert rows["nav-sessions-actions"]["rect"][1] >= 800


def seed_stores(out, launch, name, values):
    # Seed via Store so Desktop's startup cache agrees with its database.
    directory = out / ("writer-" + name)
    directory.mkdir()
    (directory / "plugin.toml").write_text(
        'id = "opencode-worktree-sidebar"\nname = "Store fixture"\nversion = "0.1.0"\ncontract = "1.22"\n'
        + "".join(f'[[stores]]\nname = "{k}"\n' for k in values)
    )
    (directory / "init.js").write_text(
        'module.exports = require("@opencode/plugin").defineWindow((ctx) => {\n'
        + "".join(f'ctx.services.Store.Value("{k}", {{}}).Set({json.dumps(v)})\n' for k, v in values.items())
        + "})\n"
    )
    launch("seed-" + name, plugin=directory)


def check_install(out, launch, tap, key, session, other):
    prompt = launch("discover")
    assert "plugin-trust-cap-server-write" in prompt and "loom-filter-options" not in prompt
    assert "plugin-trust-cap-workspace-write" in prompt
    assert "plugin-trust-cap-embeds" in prompt
    assert "plugin-trust-cap-clipboard-read" in prompt
    content = json.loads((out / "discover/tree.json").read_text())["elements"]
    assert any('Enable plugin "Loom"' in e.get("text", "") for e in content)
    assert any(e.get("text") == "Package" for e in content)
    trusted = launch("trust", [tap("plugin-trust-enable", 1.4), key(",", 2.2, cmd=True)])
    assert "new-nav-mode-sessions" in trusted
    fitted = launch(
        "install-fit",
        [
            key(",", 1.4, cmd=True),
            tap("new-nav-mode-sessions", 1.9),
            key("Escape", 2.5),
        ],
        4.5,
    )
    assert "nav-sessions-actions" in fitted and "loom-next" in fitted
    restarted = launch("restart")
    assert "plugin-trust-enable" not in restarted and "loom-next" in restarted
    assert restarted["nav-sessions-actions"]["rect"][1] >= 800
    launch("choose-split", [tap("loom-filter-options", 1.6, secondary=True), tap("popup-item-split", 2.1)])
    split = launch("saved-split")
    assert "loom-filter" in split and split["sidebar-list"]["rect"][3] > 0
    again = launch(
        "choose-fit", [tap("loom-filter-options", 1.6, secondary=True), tap("popup-item-sessions", 2.1)]
    )
    assert again["sidebar-list"]["rect"][3] == 0
    search = [key("s", 1.6, cmd=True, alt=True), {"type": "type", "text": other["title"], "t": 2}]
    filtered = launch("installed-filter", search)
    assert "loom-session-" + other["id"] in filtered and "loom-session-" + session["id"] not in filtered
    assert "switcher-input" not in filtered and "loom-popup-filter" not in filtered
    for item, expected in [
        ("new", "location-pickers"),
        ("search", "switcher-input"),
        ("settings", "new-nav-mode-sessions"),
        ("automations", "automations-title"),
    ]:
        events = [tap("loom-filter-options", 1.6, secondary=True), tap("popup-item-" + item, 2.1)]
        rows = launch("installed-" + item, events)
        assert expected in rows, item
        assert not rows["nav-automations"]["focused"] or rows["nav-automations"]["rect"][1] < 800

    # Only the synthetic database just created by the harness, between launches.
    [db] = (out / "isolated-profile").rglob("opencode.sqlite")
    assert db.resolve().is_relative_to(out)
    namespace = "plugin.opencode-worktree-sidebar"

    def seed(name, values):
        seed_stores(out, launch, name, values)

    def read(name):
        with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as conn:
            row = conn.execute("SELECT value FROM state WHERE name=? AND key=?", (namespace, name)).fetchone()
            return json.loads(row[0])

    here = session["location"]["directory"]
    there = other["location"]["directory"]
    alias = {"id": "sample", "name": "Review", "providerID": "offline", "modelID": "missing", "variant": ""}
    preferences = {
        "prompts": {"list": [{"key": "changes.explainPrompt", "text": "Explain this example."}]},
        "marquee": {"enabled": False},
        "polishButton": {"enabled": False},
    }
    seed(
        "legacy",
        {
            **preferences,
            "viewedAt": {"list": [{"key": other["id"], "at": 123}]},
            "pins": {"local": [session["id"]], "global": [other["id"]]},
            "marks": {"unread": [other["id"]]},
            "aliases": {"list": [alias]},
            "rememberAlias": {"sidebar": "alias:sample", "popup": "default"},
            "tree": {"collapsed": [session["projectID"] + "\n" + here]},
            "idleSessions": {"hide": True},
            "folders": {"hidden": [there]},
            "folderGroups": {
                "list": [
                    {
                        "id": "stored",
                        "name": "Saved group",
                        "color": "green",
                        "icon": "cat",
                        "created": 1,
                        "members": [here, there, str(out / "gone")],
                    }
                ]
            },
            "snapshot": {"projects": [], "sessions": [], "git": [], "prs": []},
        },
    )
    saved = launch("legacy")
    assert "loom-session-" + session["id"] not in saved and "loom-dir-" + here in saved
    assert "loom-dir-" + there not in saved and "loom-jump-" + other["id"] not in saved
    assert saved["loom-group-stored"]["label"] == "Saved group"
    assert read("folderGroups")["list"][0]["members"] == [here, there]
    for name, value in preferences.items():
        assert read(name) == value
    exposed = launch(
        "unhide",
        [
            tap("loom-filter-options", 1.6, secondary=True),
            tap("popup-item-hidden", 2),
            tap("popup-item-all", 2.5),
            tap("loom-dir-" + here, 3),
        ],
    )
    assert "loom-jump-" + other["id"] in exposed
    assert exposed["loom-session-" + other["id"]]["rect"][1] < exposed["loom-dir-" + here]["rect"][1]
    assert "loom-session-" + session["id"] in exposed
    assert not read("tree")["collapsed"] and not read("folders")["hidden"]
    for name, value in preferences.items():
        assert read(name) == value
    assert {"key": other["id"], "at": 123} in read("viewedAt")["list"]
    for action in ["unpin", "global", "local"]:
        launch(
            "pin-" + action,
            [
                tap("loom-filter-options", 1.6, secondary=True),
                tap("popup-item-session", 2.1),
                tap("popup-item-" + action, 2.6),
            ],
        )
        pins = read("pins")
        for scope in ["local", "global"]:
            assert (session["id"] in pins[scope]) == (action == scope)
        assert other["id"] in pins["global"]
    launch("inline-unpin", [tap("loom-unpin-" + session["id"], 1.7)])
    assert session["id"] not in read("pins")["local"] and other["id"] in read("pins")["global"]
    restored = launch(
        "inline-archive",
        [tap("loom-archive-" + session["id"], 1.7), tap("toast-action-0", 2.8)],
        5,
    )
    assert "plugin-prompt-card" not in restored and "loom-session-" + session["id"] in restored
    opened = launch("read", [tap("loom-jump-" + other["id"], 1.7)])
    assert "title-" + other["id"] + ":" + other["title"] in opened
    assert not read("marks")["unread"]
    choose = [tap("loom-add-" + here, 1.7)]
    unavailable = launch("unavailable", choose)
    assert "loom-alias-sample" in unavailable and "loom-default-model" in unavailable
    cancelled = launch("cancelled", choose + [key("Escape", 2.25)])
    assert "location-pickers" not in cancelled and "loom-remember" not in cancelled
    assert read("rememberAlias") == {"sidebar": "alias:sample", "popup": "default"}
    picker = launch("installed-picker", choose + [tap("loom-other-model", 2.25)])
    assert "model-presets-search" in picker or "unpaid-models-dialog" in picker
    assert read("rememberAlias") == {"sidebar": "", "popup": "default"}
    assert read("idleSessions")["hide"]
    seed(
        "partial",
        {
            "pins": {"local": [None, session["id"]]},
            "marks": {"unread": False},
            "folderGroups": {"list": [None, {"id": "old"}]},
            "aliases": {"list": [{}, alias]},
            "snapshot": {"git": [None], "sessions": [None, {}], "projects": [{"directories": False}]},
            "popupTabVisibility": {"hidden": 42},
        },
    )
    recovered = launch("partial", [key("e", 1.7, cmd=True, shift=True)])
    assert "loom-popup-filter" in recovered and "loom-session-" + session["id"] in recovered
    assert "loom-alias-sample" in launch("partial-alias", choose)
    assert "loom-show" in launch("installed-restore", [key("l", 1.8, cmd=True, alt=True)])
    restored = launch("restored-restart")
    assert "loom-show" in restored and restored["nav-automations"]["rect"][1] < 600
    fallback = launch("installed-fallback", search)
    assert fallback["switcher-input"]["text"] == other["title"]
    target = {"session": session["id"], "repo": "Example/Demo", "number": 17}
    seed(
        "single-pr",
        {
            "prTabs": {"list": [target]},
            "closedPanels": {"list": [{"session": session["id"], "ids": ["pr"], "selected": "pr"}]},
        },
    )
    launch("single-pr")
    assert any(
        "pr/example/demo/17" in e.get("key", "")
        for e in json.loads((out / "single-pr/tree.json").read_text())["elements"]
    )
    assert read("prTabs") == {"list": [target]}
    # Restart between the old model picker migration's two writes. The
    # destination already exists while the old flag still requests migration.
    seed("interrupted", {"settings": {"modelPicker": True}, "afterCreate": {"do": "picker"}})
    for name in ["migration-resume", "migration-repeat"]:
        launch(name)
        assert read("settings") == {"modelPicker": False}
        assert read("afterCreate") == {"do": "picker"}
