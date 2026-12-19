"""Exercise Review PR on a disposable repo with local-only Git and a denied clipboard."""

import json
import plistlib
import shutil
import subprocess
from pathlib import Path


def workflow_link(out):
    """Run the workflow's parser without invoking Services, AppleScript or the clipboard."""
    source = (out / "plugin/src/quick-action.ts").read_text()
    document = source.split("const DOCUMENT = String.raw`")[1].split("`")[0]
    params = plistlib.loads(document.encode())["actions"][0]["action"]["ActionParameters"]
    assert params["shell"] == "/bin/zsh"
    script = params["COMMAND_STRING"]
    shell, automation = script.split("osascript <<'EOF'")
    assert 'tell application id "ai.opencode.desktop" to activate' in automation
    assert automation.index("if not (frontmost") < automation.index(
        'keystroke "e" using {command down, option down, shift down}'
    )
    assert shell.count("pbcopy") == 1

    def extract(value, copy="cat"):
        command = shell.replace("pbcopy", copy) + "\necho reached-automation >&2"
        return subprocess.run(
            ["/bin/zsh", "-f", "-c", command, "workflow", value],
            cwd=out,
            env={"HOME": str(out), "PATH": "/usr/bin:/bin"},
            capture_output=True,
            text=True,
            check=False,
        )

    url = "https://github.com/example/second/pull/17"
    for text in [
        "example/second#17",
        url + "/files",
        "http://www.github.com/example/second/pull/17#discussion",
    ]:
        result = extract(text)
        assert result.returncode == 0 and result.stdout == url and "reached-automation" in result.stderr
    for failed in [extract("unrelated text"), extract(url, "false")]:
        assert failed.returncode and not failed.stdout and "reached-automation" not in failed.stderr
    return result.stdout


def check_review(out, env, repo, launch, tap, key, request):
    assert env["GIT_ALLOW_PROTOCOL"] == "file"

    def git(path, *args):
        return subprocess.check_output(["git", *args], cwd=path, env=env, text=True).strip()

    assert "plugin-trust-cap-clipboard-read" in launch("discover")
    launch(
        "trust",
        [
            tap("plugin-trust-enable", 1.4),
            key(",", 2, cmd=True),
            tap("new-nav-mode-sessions", 2.5),
            key("Escape", 3),
        ],
    )
    start = [key("e", 1.8, cmd=True, alt=True, shift=True)]
    picker = launch("picker", start)
    assert "loom-review-17" in picker
    choose = start + [key("Enter", 2.95)]
    options = launch("options", choose, 5)
    preview = "loom-review-preview-" + str(repo)
    create = "loom-review-new-" + str(repo)
    dirty = "loom-review-stash-" + str(out / "refunds")
    assert create in options and dirty in options and preview in options
    folder = [
        key("e", 1.6, cmd=True, shift=True),
        {"type": "type", "text": "branch:main", "t": 2, "every": 0.012},
        tap("loom-popup-folder-" + str(repo), 2.9),
        tap("popup-item-review", 3.6),
        key("Enter", 5),
    ]
    for action in ("new", "checkout"):
        cancel = folder + [tap("loom-review-" + action + "-" + str(repo), 6.5), tap("loom-review-close", 7)]
        closed = launch("cancel-" + action, cancel, 8)
        assert "loom-review-confirm" not in closed and not (out / "checkouts").exists()
    launch("cancel", choose + [tap(dirty, 4.3), tap("loom-review-close", 4.8)], 5.7)
    assert not (out / "checkouts").exists() and not git(repo, "stash", "list")
    assert (out / "refunds/source.ts").read_text() == "export const value = true"
    view = launch("preview", choose + [tap(preview, 4.3)], 7)
    assert "loom-detail-title" in view and not (out / "checkouts").exists()
    assert "side-tab-opencode-worktree-sidebar-changes_example_demo_17" in view
    new = launch("create", choose + [tap(create, 4.3), tap("loom-review-confirm", 4.9)], 9)
    assert "loom-detail-title" in new
    [path] = (out / "checkouts").read_text().splitlines()
    target = Path(path)
    assert target.is_relative_to(out) and target != repo
    assert git(target, "branch", "--show-current") == "contributor/test"
    assert git(repo, "branch", "--show-current") == "main" and not git(repo, "status", "--porcelain")
    assert any(row["location"]["directory"] == path for row in request("session")["data"])
    reused = launch("reuse", choose + [tap("loom-review-reuse-" + path, 4.5)], 7)
    assert "loom-detail-title" in reused and (out / "checkouts").read_text().splitlines() == [path]
    direct = launch(
        "reader", choose + [tap("loom-review-reuse-" + path, 4.5), tap("loom-detail-review", 7)], 9
    )
    assert "loom-review-reuse-" + path in direct
    assert (out / "refunds/source.ts").read_text() == "export const value = true"
    # A separate copy supplies a valid clipboard link and two missed agent offers.
    fixture = out / "review-offers"
    shutil.copytree(out / "plugin/gui", fixture)
    picker = fixture / "review-picker.js"
    picker.write_text(
        picker.read_text().replace(
            'Promise.reject(new Error("Denied"))',
            f"Promise.resolve({json.dumps(workflow_link(out))})",
        )
    )
    init = fixture / "init.js"
    init.write_text(
        init.read_text().replace(
            "agentPrs(ctx, data.rpc)",
            """
    ctx.services.Store.Value("agentPrs",{mode:"open"}).Set({mode:"suggest"})
    agentPrs(ctx,async (_,input)=>{
      const prs={}
      for(const id of input.sessionIDs)prs[id]=[
        {repo:"example/demo",number:17,auto:false,at:Math.floor(ctx.services.System.Now())-2},
        {repo:"example/demo",number:21,auto:true,at:Math.floor(ctx.services.System.Now())-1}
      ]
      return {prs}
    })
    """,
        )
    )
    offered = launch("offers", plugin=fixture)
    assert "loom-detail-title" in offered
    assert any(e.get("text") == "PR #21" or e.get("label") == "PR #21" for e in offered.values())
    remote = launch("remote", start + [key("Enter", 2.7)], 5, plugin=fixture)
    assert "loom-review-preview" in remote and preview not in remote
    opened = launch(
        "remote-open", start + [key("Enter", 2.7), tap("loom-review-preview", 4)], 6, plugin=fixture
    )
    assert opened["loom-detail-title"]["text"] == "Second repository"
    assert "side-tab-opencode-worktree-sidebar-changes_example_second_17" in opened
    assert (out / "checkouts").read_text().splitlines() == [path]
    git(target, "branch", "-m", "previous-review")
    refunds = out / "refunds"
    scroll = {"type": "scroll", "x": 600, "y": 475, "dy": -230, "t": 4.3, "dur": 0.4}
    backed = launch("backup", choose + [scroll, tap(dirty, 5.3), tap("loom-review-confirm", 6)], 10)
    assert "loom-detail-title" in backed
    assert git(refunds, "branch", "--show-current") == "contributor/test"
    assert git(repo, "show", "stash@{0}^3:source.ts") == "export const value = true"
    assert not git(refunds, "status", "--porcelain")
    git(refunds, "branch", "-m", "saved-review")
    clean = "loom-review-checkout-" + str(repo)
    checked = launch("clean", choose + [tap(clean, 4.4), tap("loom-review-confirm", 5)], 9)
    assert "loom-detail-title" in checked
    assert git(repo, "branch", "--show-current") == "contributor/test"
    assert (out / "checkouts").read_text().splitlines() == [path, str(refunds), str(repo)]
