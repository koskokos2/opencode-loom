"""Stage a mixture of edited files and new directories with the packaged viewer."""

import subprocess


def check_bulk_stage(out, env, repo, git, launch, tap, key):
    assert repo.resolve().is_relative_to(out) and env["GIT_ALLOW_PROTOCOL"] == "file"
    tracked = [repo / f"tracked-{i}.txt" for i in range(15)]
    for file in tracked:
        file.write_text("before\n")
    git("add", "--", *(file.name for file in tracked))
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "Fixture")
    for file in tracked:
        file.write_text("after\n")
    paths = {file.name for file in tracked}
    for folder, count in (("docs", 946), ("tools", 100), ("examples", 14)):
        (repo / folder).mkdir()
        for i in range(count):
            path = f"{folder}/entry-{i:04}.txt"
            (repo / path).write_text("An example change.\n" * 20 + path + "\n")
            paths.add(path)

    def staged():
        raw = subprocess.check_output(
            ["git", "diff", "--cached", "--name-only", "-z"], cwd=repo, env=env, text=True
        )
        return set(filter(None, raw.split("\0")))

    def click(x, y, t):
        return {"type": "tap", "x": x, "y": y, "t": t}

    assert "plugin-trust-cap-embeds" in launch("discover")
    launch(
        "trust",
        [
            tap("plugin-trust-enable", 1.5),
            key(",", 2, cmd=True),
            tap("new-nav-mode-sessions", 2.6),
            key("Escape", 3.1),
        ],
    )
    env["OPENCODE_BROWSER_LIVE_TEST"] = "1"
    count = "loom-changes-" + str(repo)
    files = launch("files", [tap(count, 2.6)], 20)
    assert files[count]["label"] == f"{len(paths)} changed files · Changes"
    assert not staged()
    # Center of Stage all beside the compact “0 staged” count.
    stage = launch("stage", [click(878, 654, 6)], 13)
    assert stage[count]["label"] == files[count]["label"]
    assert staged() == paths
    # Unstaged is empty now. Select All and toggle the file tree in Full width.
    launch("staged", [click(777, 74, 5), click(763, 162, 5.6)], 8)
    full = launch("unstage", [tap("loom-full-width-side", 4.5), click(710, 144, 7)], 13)
    assert "loom-collapse" in full
    assert not staged()
    assert all((repo / path).exists() for path in paths)
    restored = launch("restored", [tap("loom-collapse", 4.5)], 8)
    assert restored[count]["label"] == files[count]["label"]
