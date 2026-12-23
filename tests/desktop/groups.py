"""Folder gestures use the host's measured rectangles, including after list reflow."""

import json
import subprocess
from concurrent.futures import ThreadPoolExecutor
from threading import Event

from sidebar import elements, seeded


def center(row):
    x, y, w, h = row["rect"]
    return x + w / 2, y + h / 2


def click(row, t):
    x, y = center(row)
    return {"type": "tap", "x": x, "y": y, "t": t}


def drag(source, target, t):
    x, y = center(source)
    u, v = center(target)
    return {"type": "drag", "x": x, "y": y, "dx": u - x, "dy": v - y, "t": t, "dur": 0.45}


def matching(rows, prefix):
    return [e for k, e in rows.items() if k and k.startswith(prefix)]


def text(out, name):
    return [e.get("text", "") for e in json.loads((out / name / "tree.json").read_text())["elements"]]


def members(out, name, rows):
    """The folders drawn along a group's rail."""

    def row(path):
        return path.split("/rows/")[1].split("/")[0] if "/rows/" in path else None

    capture = json.loads((out / name / "tree.json").read_text())["elements"]
    railed = {row(e["path"]) for e in capture if e["rect"][2] == 1.5}
    return [k for k, e in rows.items() if k and k.startswith("loom-dir-") and row(e["path"]) in railed]


def plain_menu(out, name):
    rows = json.loads((out / name / "tree.json").read_text())["elements"]
    menu = [e for e in rows if "/popup-item-" in e["path"]]
    assert not any(e["role"] == "icon" for e in menu), name
    return [e["label"] for e in menu if e["role"] == "menuitem"]


def check_groups(out, run, tap, key, menu):
    def check(name, events):
        return run(name, events, "sessions")

    start = menu("sessions")
    base = check("folders", start)
    first, second, *_ = matching(base, "loom-dir-")
    source = matching(base, "loom-dir-")[0]
    folded = check("click-name", start + [click(first, 1.4)])
    assert folded[second["key"]]["rect"][1] < second["rect"][1]
    create = start + [drag(source, second, 1.4)]
    run("drop-label", create, "sessions", fixture_at=1.8)
    assert "Group" in text(out, "drop-label")
    editor = check("group-editor", create)
    for viewport in ("loom-group-icons", "loom-categories"):
        assert viewport + "-fade-start" not in editor
        rect = editor[viewport + "-fade-end"]["rect"]
        assert rect[2 if viewport == "loom-categories" else 3] == 24
    x, y, w, h = editor["loom-categories"]["rect"]
    scroll = {"type": "scroll", "t": 2.4, "x": x + w / 2, "y": y + h / 2, "dx": -250, "dur": 0.5}
    shifted = check("categories-scroll", create + [scroll])
    assert "loom-categories-fade-start" in shifted and "loom-categories-fade-end" in shifted
    assert len(matching(editor, "loom-icon-")) > 25
    assert "loom-group-save" in editor
    assert editor["loom-group-chip"]["rect"][2:] == [32, 32]
    assert editor["loom-color-cyan"]["rect"][2:] == [18, 18]
    assert editor["loom-icon-cat"]["rect"][3] == 32
    animals = check("animals", create + [tap("loom-category-Animals", 2.35)])
    assert "loom-icon-cat" in animals and "loom-icon-currency-euro" not in animals
    buildings = create + [tap("loom-category-Buildings", 2.15)]
    change = buildings + [
        tap("loom-color-cyan", 2.3),
        tap("loom-group-find", 2.6),
        {"type": "type", "text": "kitten", "t": 2.8},
    ]
    icons = check("icon-search", change)
    assert "loom-group-icons-fade-start" not in icons and "loom-group-icons-fade-end" not in icons
    assert "loom-icon-cat" in icons and "loom-icon-dog" not in icons
    assert "loom-categories" not in icons
    # The list keeps the current session visible, which can clip the first group.
    save = change + [
        tap("loom-icon-cat", 3.4),
        tap("loom-group-save", 3.8),
        {"type": "scroll", "t": 4, "x": 110, "y": 220, "dy": 120, "dur": 0.1},
    ]
    made = check("grouped", save)
    (header,) = matching(made, "loom-group-")
    assert header["label"] == second["label"]
    reveal = save + [{**click(header, 4.5), "type": "secondary-click"}]
    member = save + [tap(first["key"], 4.4, secondary=True)]
    check("group-menu", reveal)
    assert plain_menu(out, "group-menu") == ["Edit", "Ungroup"]
    check("member-menu", member)
    assert plain_menu(out, "member-menu")[-2:] == ["Remove from group", "Hide folder"]
    removed = check("remove-via-menu", member + [tap("popup-item-remove-group", 4.9)])
    assert members(out, "remove-via-menu", removed) == [second["key"]]
    edit = reveal + [tap("popup-item-edit", 4.9)]
    edited = check("edit-group", edit)
    assert "loom-no-icon" in edited and "cat" in text(out, "edit-group")
    ungrouped = check("ungroup", reveal + [tap("popup-item-ungroup", 4.9)])
    assert not matching(ungrouped, "loom-group-")
    collapse = save + [click(header, 4.6)]
    closed = check("collapse-group", collapse)
    (folded,) = matching(closed, "loom-group-")
    (repos,) = matching(closed, "loom-repos-")
    assert header["rect"][3] == 22 and folded["rect"][3] == 44
    assert header["rect"][1] == folded["rect"][1]
    assert first["label"] in repos["text"] and second["label"] in repos["text"]
    assert first["key"] not in closed and second["key"] not in closed
    third = matching(closed, "loom-dir-")[0]
    joined = check("add-collapsed", collapse + [drag(third, matching(closed, "loom-group-")[0], 5.6)])
    (names,) = matching(joined, "loom-repos-")
    assert third["key"] not in joined and len(names["text"].split(" · ")) == 3
    release = check(
        "remove-member", save + [drag(made[source["key"]], matching(made, "loom-session-")[-1], 4.7)]
    )
    assert members(out, "remove-member", release) == [second["key"]]
    onto = save + [drag(matching(made, "loom-dir-")[-1], made[second["key"]], 4.7)]
    run("drop-label-add", onto, "sessions", fixture_at=5.13)
    assert "Add to group" in text(out, "drop-label-add")
    inside = [
        row for row in matching(made, "loom-session-") if row["rect"][1] < matching(made, "loom-dir-")[2]["rect"][1]
    ]
    kept = check("drop-inside", save + [drag(made[source["key"]], inside[-1], 4.7)])
    assert members(out, "drop-inside", kept) == [first["key"], second["key"]]
    # The folder of the open session takes over its highlight while collapsed.
    opened = next(row for row in matching(base, "loom-session-") if row["fill"] != "#00000000")
    parent = [row for row in matching(base, "loom-dir-") if row["rect"][1] < opened["rect"][1]][-1]
    away = {"type": "move", "t": 2, "x": 700, "y": 400}
    shut = check("collapse-open", start + [click(parent, 1.4), away])
    assert opened["key"] not in shut and shut[parent["key"]]["fill"] == opened["fill"]
    popup = [key("e", cmd=True, shift=True)]
    all_rows = check("popup-folders", popup)
    pop_drag = drag(
        matching(all_rows, "loom-popup-dir-")[0], matching(all_rows, "loom-popup-dir-")[1], 1.3
    )
    saved = check("popup-group", popup + [pop_drag, tap("loom-group-save", 2.4)])
    assert matching(saved, "loom-popup-group-") and matching(saved, "loom-group-")
    compact = run("compact-folders", popup, "sessions", width=400)
    gesture = drag(
        matching(compact, "loom-popup-dir-")[0], matching(compact, "loom-popup-dir-")[1], 1.4
    )
    small = run("compact-editor", popup + [gesture], "sessions", width=400, scheme="dark")
    resized = run(
        "resize-icons",
        popup + [gesture, {"type": "resize", "t": 2.5, "dw": 112, "dh": 0, "dur": 0.4}],
        "sessions",
        width=400,
    )
    for grid in (small, resized, editor):
        left, _, span, _ = grid["loom-group-width"]["rect"]
        top = grid["loom-icon-cat"]["rect"][1]
        first_row = [r["rect"] for r in matching(grid, "loom-icon-") if r["rect"][1] == top]
        assert len(first_row) == int((span - 32 + 4) // 36)
        assert all(r[2] >= 32 for r in first_row)
        assert abs(max(x + w for x, _, w, _ in first_row) - (left + span - 16)) < 0.1
    assert small["loom-icon-cat"]["rect"][2] >= 32
    assert small["loom-group-find"]["rect"][0] + small["loom-group-find"]["rect"][2] < 400
    query = start + [
        tap("loom-filter", 1.25),
        {"type": "type", "t": 1.55, "text": "Retry uploads", "every": 0.03},
    ]
    keep = check("keep-query", query + [key("Enter", 2.2, shift=True)])
    assert any("Retry uploads" in e.get("text", "") for e in matching(keep, "title-"))
    assert len(matching(keep, "loom-session-")) == 1
    recall = query + [key("Enter", 2.2), tap("loom-filter", 3), key("ArrowUp", 3.3)]
    previous = check("recall", recall)
    assert len(matching(previous, "loom-session-")) == 1 and "Retry uploads" in text(out, "recall")
    recent = check(
        "recent",
        query
        + [key("Enter", 2.2), tap("loom-filter-options", 3, secondary=True), tap("popup-item-searches", 3.4)],
    )
    assert "popup-item-0" in recent


def prepare(out, env, git):
    env["GIT_ALLOW_PROTOCOL"] = "file"
    (out / "ready").touch()
    git("remote", "add", "origin", "https://github.com/example/demo.git")
    second = out / "payments"
    second.mkdir()
    for args in [
        ["init", "-b", "main"],
        [
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "--allow-empty",
            "-m",
            "Second repository",
        ],
        ["switch", "-c", "feat/refunds"],
    ]:
        subprocess.run(["git", *args], cwd=second, env=env, check=True, capture_output=True)
    return second


def check_branches(out, run, tap, key, request, url, first, second, gui):
    sessions = [
        request("session", {"title": f"Task {i}", "location": {"directory": str(directory)}})["data"]
        for i, directory in enumerate([first, second])
    ]
    assert sessions[0]["projectID"] != sessions[1]["projectID"]

    def check(name, events=(), **options):
        return run(name, events, live=(url, sessions[0]["id"]), at=5, **options)

    base = check("branches")
    assert base["loom-suggestion"]["radius"] == 8
    assert "loom-suggest" in base and "#17" in base["loom-branch-pr-" + str(first)]["label"]
    (mark,) = matching(base, "loom-strip-")
    assert "#17" in mark["label"]
    for key_name, target in (("strip", mark["key"]), ("branch", "loom-branch-pr-" + str(first))):
        actions = check(key_name + "-context", [tap(target, 3.2, secondary=True)])
        assert all(
            "popup-item-" + action in actions for action in ("open-pr", "github", "copy-pr", "copy-branch")
        )
    check("branch-card", [{"type": "move", "t": 3.2, "key": "loom-branch-pr-" + str(first)}])
    card = text(out, "branch-card")
    assert any("#17 · Open" in label for label in card) and str(first) not in card
    folder = [tap("loom-dir-" + str(first), 3.2, secondary=True)]
    normal = check("folder-menu", folder)
    expected = [
        "Changes",
        "Review PR",
        "Open in editor",
        "Reveal in Finder",
        "Pull",
        "Push",
        "Switch branch",
        "Git activity",
        "Add to group",
        "Hide folder",
    ]
    if "popup-item-worktree-remove" in normal:
        expected.append("Delete worktree")
    assert plain_menu(out, "folder-menu") == expected, plain_menu(out, "folder-menu")
    check("choose-group", folder + [tap("popup-item-group", 3.8)])
    choices = plain_menu(out, "choose-group")
    assert choices[0].startswith("New group with ") and choices[-1] == "New group", choices
    alternate = check("folder-alt", [{"t": 2.9, "hold": "alt"}, *folder, {"t": 3.5, "hold": ""}])
    assert "popup-item-copy-pr" in alternate and "popup-item-discard" in alternate
    assert plain_menu(out, "folder-alt") == [
        "Discard changes",
        "Copy PR link",
        "Open in editor",
        "Copy path",
        *expected[4:],
    ]
    assert "loom-detail-title" in check("strip-open", [tap(mark["key"], 3.2)])
    choose = [key("e", 1.1, cmd=True, shift=True), tap("loom-popup-new", 1.6)]
    branch = "loom-choice-pr-" + str(first)
    assert "#17" in check("new-branch", choose)[branch]["label"]
    assert "popup-item-copy-pr" in check("new-branch-menu", choose + [tap(branch, 3.2, secondary=True)])
    assert "loom-detail-title" in check("new-branch-open", choose + [tap(branch, 3.2)])

    # The second folder was active more recently. Select the first folder,
    # then give it a new session while the picker is open.
    def bump_first():
        Event().wait(3.4)
        request("session", {"title": "Updated task", "location": {"directory": str(first)}})

    def folders(rows):
        return [e for e in matching(rows, "choice-") if e.get("label") in (first.name, second.name)]

    down_to_first = choose + [key("ArrowDown", 2.6)]
    before = folders(check("new-order", down_to_first))
    assert before[1]["label"] == first.name and before[1]["itemSelected"]
    with ThreadPoolExecutor(max_workers=1) as pool:
        change = pool.submit(bump_first)
        after = folders(check("new-reordered", down_to_first, exact=True))
        change.result()
    assert after[0]["label"] == first.name and after[0]["itemSelected"]
    requests = [key("e", 1.1, cmd=True, shift=True), tap("loom-popup-prs", 1.6)]
    cards = check("picker-prs", requests)
    requested = check("picker-requested", requests + [key("ArrowRight", 2.8)])
    assert requested["loom-popup-source-requested"]["itemSelected"]
    mine = check("picker-mine", requests + [key("ArrowRight", 2.8), key("ArrowLeft", 3.5)])
    assert mine["loom-popup-source-mine"]["itemSelected"]
    first_pr, second_pr = matching(cards, "loom-popup-pr-example/")
    assert first_pr["itemSelected"]
    down = requests + [key("ArrowDown", 3.6)]
    selected = check("picker-pr-actions", down + [key(".", 4.05, cmd=True)])
    assert selected[second_pr["key"]]["itemSelected"]
    assert selected["popup-item-open-pr"]["label"] == "Open PR #" + second_pr["key"].split("#")[-1]
    assert selected["popup-item-open-pr"]["rect"][0] > selected[second_pr["key"]]["rect"][0] + 200
    refreshed = check("picker-pr-refresh", down + [tap("loom-popup-refresh", 3.95)])
    assert refreshed[second_pr["key"]]["itemSelected"]
    assert "popup-item-copy-branch" in check(
        "picker-pr-context", requests + [tap(first_pr["key"], 3.6, secondary=True)]
    )
    assert "loom-detail-title" in check("picker-pr-open", down + [key("Enter", 3.95)])
    plugin = seeded(out, gui, "counts", {"stripStyle": {"by": "counts"}})
    prs = run("strip-prs", [tap("loom-strip-prs", 3.2)], live=(url, sessions[0]["id"]), at=5, plugin=plugin)
    assert any(k and k.startswith("popup-item-") and "#17" in row.get("label", "") for k, row in prs.items())
    assert "loom-suggest" not in check("dismiss", [tap("loom-dismiss-group", 3.2)])
    create = [tap("loom-suggest", 3.1), tap("loom-group-save", 3.8)]
    (group,) = matching(check("suggested", create), "loom-group-")
    assert group["label"] == "refunds"
    # With its sessions folded away, the last folder's rail still runs beside its branch line.
    last = "loom-dir-" + str(first)
    ended = check("rail-end", create + [tap(last, 4.3)])
    x, y, _, h = ended[last]["rect"]
    rails = [e["rect"] for e in elements(out, "rail-end") if e["rect"][2] == 1.5]
    assert h == 45 and [x + 14.25, y + 25, 1.5, h - 34] in rails, (ended[last]["rect"], rails)
    filtered = check("branch-pr", [tap("loom-filter", 3.1), {"type": "type", "text": "#17", "t": 3.4}])
    assert "loom-session-" + sessions[0]["id"] in filtered
    assert "loom-session-" + sessions[1]["id"] not in filtered
