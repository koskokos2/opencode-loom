"""Drive the native account dialog with simulated RPC replies and no browser launch."""

import json
import shutil


def check_linear(out, run, tap, key, menu, gui):
    plugin = out / "accounts"
    shutil.copytree(gui, plugin)
    dialog = plugin / "linear.js"
    # Never send the test sign-in link to the user's browser.
    dialog.write_text(dialog.read_text().replace("System.OpenExternal(login.url)", "void login.url"))
    assert "OpenExternal" not in dialog.read_text()
    init = plugin / "init.js"
    mock = """
    let starting = 0
    let account = "First"
    let complete = false
    let cancelled = false
    data.rpc = async (name,input) => {
      if (name === "linearAvailable") return {available:true}
      // A real reply always takes a moment, and Desktop drops it when its task was cancelled.
      await task.wait(0.05)
      if (name === "linearAuth" && starting-- > 0) return {status:"pending"}
      if (name === "linearAuth") return {status:"connected",canSignIn:true,account,message:cancelled?"Cancelled":""}
      if (name === "linearTeams") return {status:"ok",teams:[{id:account,name:account+" team"}]}
      if (name === "linearSignIn") return {status:"ok",attemptID:"demo",mode:"code",url:"https://example.invalid/"}
      if (name === "linearSignInComplete") {
        complete = input.code === "next"
        return {ok:complete,output:complete ? "" : "Code rejected"}
      }
      if (name === "linearSignInCancel") {
        cancelled=true
        return {}
      }
      if (name === "linearSignInStatus") {
        if (complete) account="Second"
        return {status:complete ? "complete" : "pending"}
      }
      if (name === "linearSprintPrs") {
        const title = account+" pull request"
        const prs=[{repo:"example/demo",number:1,branch:"test",state:"open",updated:1,title}]
        return {status:"ok",tickets:[{id:"ABC-1",title:"Trial",prs}]}
      }
      return {status:"ok",prs:[]}
    }
    """
    init.write_text(init.read_text().replace("const prs =", mock + "\n  const prs ="))

    slow = out / "accounts-starting"
    shutil.copytree(plugin, slow)
    code = (slow / "init.js").read_text()
    assert code.count("let starting = 0") == 1
    (slow / "init.js").write_text(code.replace("let starting = 0", "let starting = 2"))

    def launch(case, events, plugin=plugin):
        rows = run(case, events, plugin=plugin)
        elements = json.loads((out / case / "tree.json").read_text())["elements"]
        return rows, [e.get("text") for e in elements]

    panel = menu("prs")
    opened = panel + [tap("loom-teams", 1.5)]
    ready, shown = launch("starting", opened + [key("Tab", 5)], slow)
    assert "loom-team-First" in ready and "First · connected" in shown
    start = opened + [tap("loom-login", 2)]
    assert "loom-login-code" in launch("sign-in", start)[0]
    cancelled, messages = launch("cancel", start + [tap("loom-login-cancel", 2.4), key("Tab", 4)])
    assert "Cancelled" in messages and "loom-team-First" in cancelled and "loom-login-code" not in cancelled
    closed, messages = launch("escape", start + [key("Escape", 2.4), tap("loom-teams", 4)])
    assert "Cancelled" in messages and "loom-team-First" in closed and "loom-login-code" not in closed

    def submit(value):
        return start + [
            tap("loom-login-code", 2.3),
            {"type": "type", "t": 2.5, "text": value},
            tap("loom-login-submit", 2.8),
            key("Tab", 4.2),
        ]

    assert "Code rejected" in launch("rejected", submit("bad"))[1]
    switched, shown = launch("switched", submit("next"))
    assert "loom-team-Second" in switched and "loom-team-First" not in switched
    assert "Second pull request" in shown and "First pull request" not in shown
    disabled, _ = launch("disabled", opened + [tap("loom-sprint-enabled", 2), key("Escape", 2.5)])
    assert "loom-source-sprint" not in disabled
