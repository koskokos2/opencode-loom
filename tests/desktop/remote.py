"""Mark a local session as waiting while the window works with a second OpenCode server."""

import json
import shutil
import subprocess

from sidebar import elements

SOURCE = """const plugin = require("@opencode/plugin")
module.exports = plugin.defineApp((ctx) => {
  const source = ctx.AddServerSource({ id: "test", title: "Test", connect: () => true })
  source.SetEntries([{ id: "second", name: "Second", state: "ready", http: %s }], true)
})
"""
ALIAS = {"id": "sample", "name": "Quick", "providerID": "fixture", "modelID": "test", "variant": ""}
SEED = """ctx.services.Store.Value("aliases", { list: [] }).Set({ list: [%s] })
"""
SWITCH = """task.delay(2, () => ctx.services.Servers.Connect("opencode-worktree-sidebar:second"))
"""


def remote_plugin(out, gui, url, password):
    plugin = out / "plugin-remote"
    shutil.copytree(gui, plugin)
    http = {"url": url, "password": password}
    (plugin / "app.js").write_text(SOURCE % json.dumps(http))
    manifest = plugin / "plugin.toml"
    text = manifest.read_text()
    assert "capabilities = [" in text and "\napp = " not in text
    manifest.write_text(text.replace("capabilities = [", 'app = "app.js"\ncapabilities = ["servers", ', 1))
    init = plugin / "init.js"
    code = init.read_text()
    assert code.count("const data =") == 1
    init.write_text(code.replace("const data =", SWITCH + "const data ="))
    return plugin


def check_alias(out, run, tap, url, idle, plugin):
    """A model of the first server can start a session there, though the second server doesn't have it."""
    init = plugin / "init.js"
    init.write_text(init.read_text().replace("const data =", SEED % json.dumps(ALIAS) + "const data =", 1))
    away = [tap("home", 3.5)]
    rows = run("alias-folders", away, live=(url, idle), at=5, exact=True, plugin=plugin)
    folder = next(k for k in rows if k and k.startswith("loom-add-"))
    choose = away + [tap(folder, 5)]
    rows = run("alias-remote", choose, live=(url, idle), at=6.5, exact=True, plugin=plugin)
    assert rows["loom-alias-sample"]["focusable"]
    assert not any("Unavailable" in str(e.get("text")) for e in elements(out, "alias-remote"))
    pick = choose + [tap("loom-alias-sample", 6.5)]
    rows = run("alias-draft", pick, live=(url, idle), at=9, exact=True, plugin=plugin)
    assert "prompt" in rows and "loom-alias-sample" not in rows
    assert not any("was unavailable" in str(e.get("text")) for e in elements(out, "alias-draft"))


def check_alias_editor(out, run, tap, url, idle, plugin):
    """Editing an alias from the second server offers the first server's models."""
    init = plugin / "init.js"
    show = 'task.delay(4, () => ctx.services.Dialog.Open("aliases"))\n'
    init.write_text(init.read_text().replace("const data =", show + "const data =", 1))
    edit = [tap("home", 3.5), tap("loom-edit-alias-sample", 5)]
    rows = run("alias-edit-remote", edit, live=(url, idle), at=7, exact=True, plugin=plugin)
    # Both servers have OpenCode's built-in models, but only the first has this one.
    assert 'loom-model-choice-["fixture","test"]' in rows
    texts = [e.get("text") for e in elements(out, "alias-edit-remote")]
    assert "Local fixture" in texts


def check_remote(out, run, tap, url, gui, cli, env, waiting, idle):
    """`waiting` has asked for permission on the first server, whose session `idle` is on screen."""
    home = out / "second"
    home.mkdir()
    folders = {k: str(home / k) for k in env if k == "HOME" or k.startswith("XDG_")}
    proc = subprocess.Popen(
        [cli, "serve", "--hostname", "127.0.0.1", "--port", "0"],
        cwd=home,
        env={**env, **folders},
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    try:
        line = proc.stdout.readline().strip()
        assert line and line.split()[-1].startswith("http://127.0.0.1:"), line
        second = line.split()[-1]
        assert second != url
        plugin = remote_plugin(out, gui, second, env["OPENCODE_SERVER_PASSWORD"])
        for name, events, extra in [
            ("waiting-local", [], {}),
            ("waiting-remote", [tap("home", 3.5)], {"plugin": plugin}),
        ]:
            # The strip's filter lists only the sessions that count as waiting.
            only = [tap("loom-filter-options", 6, secondary=True)]
            only += [{"type": "move", "key": "popup-item-activity", "t": 6.5}, tap("popup-item-waiting", 7)]
            shown = run(name, events + only, live=(url, idle), at=8.5, exact=True, **extra)
            assert ("title-button" in shown) == (name == "waiting-local")
            rows = [k for k in shown if k and k.startswith("loom-session-")]
            assert rows == ["loom-session-" + waiting], (name, rows)
        check_alias(out, run, tap, url, idle, plugin)
        check_alias_editor(out, run, tap, url, idle, plugin)
    finally:
        proc.terminate()
        proc.wait(timeout=10)
