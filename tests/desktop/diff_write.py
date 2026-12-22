"""Exercise real Git writes only under the isolated test directory."""

import shutil
import subprocess


def stub_model(plugin_root):
    # Keep the server's real staged snapshot, commit hooks and local push.
    handler = plugin_root / "src/server/changes-handlers.ts"
    source = handler.read_text()
    generate = "await ctx.experimental.generate.text({ prompt })"
    assert source.count(generate) == 1
    handler.write_text(
        source.replace(generate, '{ text: input.shipping ? "Rocket draft" : "Editable draft" }')
    )


def check_diff_write(out, env, repo, git, launch, tap, key):
    assert repo.resolve().is_relative_to(out) and env["GIT_ALLOW_PROTOCOL"] == "file"
    env["OPENCODE_BROWSER_LIVE_TEST"] = "1"
    remote = out / "local.git"
    git("init", "--bare", str(remote))
    git("remote", "set-url", "origin", str(remote))
    git("config", "user.name", "Test")
    git("config", "user.email", "test@example.invalid")
    git("push", "-u", "origin", "main")

    def read(*args):
        return subprocess.check_output(["git", *args], cwd=repo, env=env, text=True).strip()

    file = repo / "size.ts"
    file.write_text("export const size = 10\n")
    git("add", "size.ts")
    git("commit", "-m", "Add size")
    file.write_text("export const size = 20\n")
    assert "plugin-trust-cap-embeds" in launch("discover")
    launch(
        "trust",
        [
            tap("plugin-trust-enable", 1.5),
            key(",", 2, cmd=True),
            tap("new-nav-mode-sessions", 2.5),
            key("Escape", 3),
        ],
    )
    launch(
        "ticket",
        [
            tap("loom-filter-options", 2, secondary=True),
            tap("popup-item-prs", 2.5),
            tap("loom-ticket-DEMO-1-example/demo#17", 5),
        ],
        7,
    )
    assert "DEMO-1 · Check checkout\\n" in (out / "ticket/tree.json").read_text()
    launch("diff", [tap("loom-changes-" + str(repo), 2.5)], 13)
    assert read("status", "--porcelain") == "M size.ts"

    def click(x, y, t):
        return {"type": "tap", "x": x, "y": y, "t": t}

    discard = [click(1162, 112, 7)]
    launch("discard-prompt", discard, 9)
    assert "Discard changes in size.ts?" in (out / "discard-prompt/tree.json").read_text()
    # Cancelling is a choice, not a failure to report.
    launch("discard-cancelled", discard + [key("Escape", 9)], 11)
    tree = (out / "discard-cancelled/tree.json").read_text()
    assert "Discard changes in" not in tree and "Cancelled" not in tree and "Fix in new session" not in tree
    assert read("status", "--porcelain") == "M size.ts"
    # Desktop starts a fresh browser for each capture. The first checkbox
    # and view menu can still be loading five seconds into a cold launch.
    stage = [click(739, 112, 7)]
    launch("stage", stage, 10)
    assert read("diff", "--cached", "--name-only") == "size.ts"
    # The staged file has left Unstaged. Switch to All before toggling it back.
    launch("unstage", [click(770, 75, 7), click(770, 170, 8), click(739, 112, 9.5)], 12)
    assert read("diff", "--cached", "--name-only") == ""
    full = launch("restage", [tap("loom-full-width-side", 4.5), click(59, 107, 6)], 8)
    assert "loom-collapse" in full
    assert read("diff", "--cached", "--name-only") == "size.ts"
    assert read("show", ":size.ts") == "export const size = 20"
    # Intercept writes in the retry probe. A retry must only regenerate the draft.
    plugin = out / "draft-probe"
    shutil.copytree(out / "plugin/gui", plugin)
    rpc = plugin / "rpc.js"
    source = rpc.read_text()
    marker = "const now = clock()"
    assert source.count(marker) == 1
    rpc.write_text(
        source.replace(
            marker,
            """
      if (method === "gitDraftCommit")
        return {ok:true, message:input.shipping ? "Rocket draft" : "Editable draft", snapshot:"a".repeat(64)}
      if (method === "gitCommit") throw Error("Unexpected commit")
      const now = clock()""",
        )
    )
    draft = [click(1104, 637, 5)]
    drafted = launch("draft", draft, 8, plugin=plugin)
    assert "loom-collapse" in drafted and "plugin-prompt-card" not in drafted
    launch("collapse-after-stage", [tap("loom-collapse", 4.5)], 6)
    manual = launch("draft-commit", [click(996, 653, 5), key("Enter", 7, cmd=True)], 9)
    assert "plugin-prompt-card" not in manual
    assert read("log", "-1", "--format=%s") == "Editable draft"
    file.write_text("export const size = 22\n")
    before = read("rev-parse", "HEAD")
    rocket = launch("rocket", [click(1043, 653, 5)], 10)
    assert "plugin-prompt-card" not in rocket
    assert read("rev-parse", "HEAD^") == before
    assert read("log", "-1", "--format=%s") == "Rocket draft"
    assert read("rev-parse", "HEAD") == read("--git-dir", str(remote), "rev-parse", "main")
    assert not read("status", "--porcelain")
    file.write_text("export const size = 21\n")
    git("add", "size.ts")
    hooks = out / "test-hooks"
    hooks.mkdir()
    git("config", "core.hooksPath", str(hooks))
    hook = hooks / "pre-commit"
    hook.write_text("#!/bin/sh\necho 'Check size failed' >&2\nexit 1\n")
    hook.chmod(0o700)
    start = read("rev-parse", "HEAD")
    message = "DEMO-1 Increase size"
    write = [click(800, 693, 5), {"type": "type", "text": message, "t": 5.4, "every": 0.02}]
    submit = write + [key("Enter", 6.2, cmd=True)]

    def recovery(action):
        return [
            click(420, 400, 8.9),
            key("i", 9.4, cmd=True, alt=True),
            tap("loom-choice-failure:" + str(repo) + ":" + action, 10.4),
        ]

    # A failed rocket can retry the message alone, never the commit or push.
    probe = rpc.read_text().replace("const state = { active:", "let attempts = 0\n  const state = { active:")
    assert "let attempts" in probe
    rpc.write_text(
        probe.replace(
            'if (method === "gitDraftCommit")',
            """if (method === "gitDraftCommit" && ++attempts === 1) return {ok:false, output:"Model unavailable"}
        if (method === "gitDraftCommit")""",
        )
    )
    retry = [click(1043, 653, 5), *recovery("draft")]
    notice = launch("retry-draft-notice", retry, 12, plugin=plugin)
    assert notice["loom-recover-change"]["label"] == "Retry drafting"
    # Capture the manually submitted message without committing in the probe.
    writer = plugin / "changes-write.js"
    writer.write_text(
        writer.read_text().replace(
            "const result = await op.run()",
            'if(method==="gitCommit"){await Dialog.AlertAsync({title:"Manual submit",body:input.message});throw Error("Intercepted")}\nconst result = await op.run()',
        )
    )
    drafted = launch(
        "retry-draft",
        retry + [tap("loom-recover-change", 11.5), click(795, 765, 14)],
        16,
        plugin=plugin,
    )
    assert drafted["plugin-prompt-card"]["label"] == "Manual submit"
    assert "Editable draft" in (out / "retry-draft/tree.json").read_text()
    assert read("rev-parse", "HEAD") == start
    failed = launch("hook", submit + recovery("commit"), 12)
    assert read("rev-parse", "HEAD") == start
    assert "Check size failed" in (out / "hook/tree.json").read_text()
    assert failed["loom-recover-change"]["label"] == "Review changes"
    hook.unlink()
    reject = remote / "hooks/pre-receive"
    reject.write_text(
        "#!/bin/sh\nif test -e rejected; then exit 0; fi\ntouch rejected\necho 'Reject test push' >&2\nexit 1\n"
    )
    reject.chmod(0o700)
    push = write + [key("Enter", 6.2, cmd=True, shift=True)]
    rejected = launch("rejected", write + [click(1030, 765, 6.2)] + recovery("push"), 12)
    assert rejected["loom-recover-change"]["label"] == "Retry push only"
    assert read("log", "-1", "--format=%s") == message
    assert read("rev-parse", "HEAD") != read("--git-dir", str(remote), "rev-parse", "main")
    reject.unlink()
    git("reset", "--soft", start)
    reject.write_text(
        "#!/bin/sh\nif test -e retried; then exit 0; fi\ntouch retried\necho 'Reject once' >&2\nexit 1\n"
    )
    reject.chmod(0o700)
    launch("push", push + recovery("push") + [tap("loom-recover-change", 11.5), key("Enter", 12.8)], 16)
    assert (remote / "retried").exists()
    assert read("rev-list", "--count", start + "..HEAD") == "1"
    assert read("log", "-1", "--format=%s") == message
    assert read("rev-parse", "HEAD") == read("--git-dir", str(remote), "rev-parse", "main")
    assert not read("status", "--porcelain")
    (out / "diff-head").write_text(read("rev-parse", "HEAD"))
    # The header leaves the revision out, as Desktop 2.5's did; the review dialog names the one it would approve.
    launch(
        "linked",
        [
            tap("side-tab-opencode-worktree-sidebar-prs", 3),
            tap("loom-pr-example/demo#17", 5),
            tap("loom-preview-approve", 7),
        ],
        8.5,
    )
    assert "commit " + read("rev-parse", "HEAD")[:7] in (out / "linked/tree.json").read_text()
    # A successful local commit can outlive its RPC reply. The result must
    # lead to inspection, never a second commit or an implicit push.
    pushed = read("rev-parse", "HEAD")
    file.write_text("export const size = 30\n")
    git("add", "size.ts")
    plugin = out / "lost-commit"
    shutil.copytree(out / "plugin/gui", plugin)
    rpc = plugin / "rpc.js"
    source = rpc.read_text()
    assert source.count("return reply.json.output") == 1
    rpc.write_text(
        source.replace(
            "return reply.json.output",
            'if(method==="gitCommit")throw Error("lost")\nreturn reply.json.output',
        )
    )
    # Here the embed only starts loading after we leave the PR tab.
    delayed = [{**event, "t": event["t"] + 4} for event in submit + recovery("commit")]
    lost = launch(
        "unconfirmed",
        [tap("side-tab-opencode-worktree-sidebar-changes", 2), *delayed],
        17,
        plugin=plugin,
    )
    assert "Result unknown" in lost["loom-git-status"]["text"]
    assert lost["loom-recover-change"]["label"] == "Review changes"
    assert "loom-git-fix" not in lost
    assert read("rev-list", "--count", pushed + "..HEAD") == "1"
    assert read("--git-dir", str(remote), "rev-parse", "main") == pushed
