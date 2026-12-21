"""Run two edits against the same disposable file through the loopback provider."""

import json
import re
from concurrent.futures import ThreadPoolExecutor
from threading import Event

from sidebar import elements, seeded


def check_activity(out, run, tap, key, menu, gui, capture):
    fitted = menu("side")
    initial = run("activity", fitted)
    mark = next(
        k
        for k, row in initial.items()
        if k and k.startswith("loom-agent-") and "Migrate config" in row["label"]
    )
    identity = mark.removeprefix("loom-agent-")
    counts = seeded(out, gui, "activity-counts", {"stripStyle": {"by": "counts"}})
    single = run("single-count", fitted + [tap("loom-only-waiting", 1.45)], plugin=counts)
    assert "loom-clear-only" not in single and "tile cache" in single["title-button"]["label"]
    grouped = fitted + [tap("loom-only-running", 1.45)]
    assert "loom-clear-only" in run("grouped-count", grouped, plugin=counts)
    switched = run("count-switch", grouped + [tap("loom-only-waiting", 2)], plugin=counts)
    assert "loom-clear-only" not in switched and "tile cache" in switched["title-button"]["label"]
    preview = fitted + [tap(mark, 1.45)]
    pinned = run("pinned", preview)
    assert "loom-agent-open" in pinned and pinned["title-button"]["label"] == initial["title-button"]["label"]
    x, y, width, height = pinned["loom-session-" + identity]["rect"]
    card = next(e for e in elements(out, "pinned") if e["path"].endswith(":popover:activity-card"))
    left, top, w, h = card["rect"]
    assert w == 320 and left == x + width + 8 and abs(top + h / 2 - y - height / 2) <= 1
    assert pinned["loom-agent-title"]["rect"][0] == left + 14
    assert pinned["loom-agent-time"]["rect"][0] < pinned["loom-agent-close"]["rect"][0]
    assert pinned["loom-agent-changes"]["rect"][0] < pinned["loom-agent-open"]["rect"][0]
    assert "loom-agent-open" not in run("close-card", preview + [tap("loom-agent-close", 2.1)])
    assert "loom-agent-open" not in run(
        "outside-card", preview + [{"type": "tap", "x": 810, "y": 440, "t": 2.1}]
    )
    popup = [key("e", cmd=True, shift=True), tap("loom-popup-" + mark.removeprefix("loom-"), 1.45)]
    assert "loom-agent-open" in run("from-all", popup, width=400, scheme="light")
    fixture = json.loads((out / "running.json").read_text())
    tasks = [{"content": "Run tests", "status": "completed"}, {"content": "Update docs", "status": "pending"}]
    for i, (kind, payload) in enumerate(
        [
            ("tool.input.started", {"name": "todowrite", "id": "todo"}),
            ("tool.called", {"input": {"todos": tasks}, "id": "todo"}),
            ("tool.success", {"id": "todo"}),
            ("step.ended", {"files": ["example.ts"]}),
        ]
    ):
        fixture["status_events"].append(
            {
                "type": "session." + kind,
                "t": 0.4 + i * 0.15,
                "data": {"sessionID": identity, "assistantMessageID": "step", **payload},
            }
        )
    source = out / "tasks.json"
    source.write_text(json.dumps(fixture))
    progress = capture("tasks", preview, source=source, scene="status", scheme="light")
    bar = progress["loom-task-progress"]
    fill = next(e for e in elements(out, "tasks") if "loom-task-progress/" in e["path"])
    assert bar["label"] == "1 of 2 tasks complete" and bar["rect"][3] == 6
    assert fill["rect"][2] * 2 == bar["rect"][2]
    assert progress["loom-agent-files"]["label"] == "Files reported this run · 1"
    assert not any(e.get("text") == "example.ts" for e in elements(out, "tasks"))
    assert "loom-agent-open" not in run("dismiss", preview + [key("Escape", 2.2)])
    opened = run("open-agent", preview + [tap("loom-agent-open", 2.1)])
    assert "Migrate config" in opened["title-button"]["label"]
    hover = fitted + [{"type": "move", "t": 1.4, "key": "loom-session-" + identity}]
    assert "loom-agent-open" not in run("hover-delay", hover, fixture_at=1.5)
    peek = run("hover", hover)
    assert "loom-agent-open" in peek
    assert "loom-agent-open" not in run("hover-close", hover + [tap("loom-agent-close", 2.2)])
    assert peek["loom-agent-preview"]["rect"][:3] == [x + width + 8, y - 12, 320]
    crowded = json.loads(source.read_text())
    crowded["status_events"][-1]["data"]["files"] = [f"example-{i}.ts" for i in range(24)]
    many_files = out / "many-files.json"
    many_files.write_text(json.dumps(crowded))
    for name, trigger in [("hover-short", hover[-1]), ("pin-short", tap(mark, 1.4))]:
        short = capture(
            name,
            [
                key("r", cmd=True, alt=True),
                {"type": "scroll", "t": 0.8, "x": 1050, "y": 200, "dy": 300, "dur": 0.2},
                trigger,
                tap("loom-agent-files", 2.1),
            ],
            source=many_files,
            height=370,
            scene="status",
        )
        assert "loom-agent-list-fade-end" in short
        card = short.get("loom-agent-preview") or next(
            e for e in elements(out, name) if e["path"].endswith(":popover:activity-card")
        )
        _, top, _, height = card["rect"]
        assert top >= 0 and top + height <= 370
        _, button, _, size = short["loom-agent-open"]["rect"]
        assert button + size <= 362
    for mode in ["vertical", "horizontal"]:
        dock = run("hover-dock-" + mode, [key("r", cmd=True, alt=True), hover[-1]], mode)
        dx, dy, *_ = dock["loom-session-" + identity]["rect"]
        assert dock["loom-agent-preview"]["rect"][:3] == [dx - 328, dy - 12, 320]
    transfer = hover + [{"type": "move", "t": 2, "key": "loom-agent-open"}]
    assert "loom-agent-open" in run("hover-transfer", transfer)
    assert "loom-agent-open" not in run(
        "hover-away", transfer + [{"type": "move", "t": 2.5, "x": 850, "y": 320}]
    )
    assert (
        "Migrate config"
        in run("hover-open", transfer + [tap("loom-agent-open", 2.4)])["title-button"]["label"]
    )
    assert "loom-agent-open" in run(
        "hover-pin", hover + [tap(mark, 2.1), {"type": "move", "t": 2.5, "x": 850, "y": 320}]
    )
    session_key = "loom-session-" + identity
    title = initial[session_key]["label"]

    def displayed(name, at=3.1, events=hover, target=session_key, **options):
        rows = run(name, events, fixture_at=at, scale=2, **options)
        assert rows[target]["label"] == title
        parent = rows[target]["path"]
        nodes = [row for row in elements(out, name) if row["path"].startswith(parent + "/")]
        text = next(row for row in nodes if row.get("text") == title)
        clip = next(
            (row for row in nodes if row.get("clips") and text["path"].startswith(row["path"] + "/")), None
        )
        if not clip:
            assert text["path"].rsplit("/", 1)[0] == parent
            return None
        left, _, width, _ = clip["rect"]
        x, _, length, _ = text["rect"]
        archive = rows[target.replace("session-", "archive-")]["rect"]
        assert abs(left + width + 6 - archive[0]) < 0.1
        return left - x, max(0, length - width), archive

    # These samples are closer together than the old 150 ms character steps.
    # The full, unchanged text must advance within a stationary viewport.
    assert displayed("title-delay", 1.5) is None
    first, travel, archive = displayed("title-hover")
    assert 0 < first < travel
    previous = first
    for i, at in enumerate([3.16, 3.22]):
        offset, distance, button = displayed(f"title-slide-{i}", at)
        assert 0 < offset - previous < 6 and distance == travel and button == archive
        previous = offset
    end, distance, _ = displayed("title-end", 6.1)
    assert abs(end - distance) < 0.1
    assert 0 < displayed("title-back", 9.5)[0] < end
    assert displayed("title-start", 12.2)[0] == 0
    assert displayed("title-leave", events=hover + [{"type": "move", "t": 2.7, "x": 500, "y": 500}]) is None
    assert displayed("title-blur", events=hover + [{"t": 2.7, "focus": False}]) is None
    assert displayed("title-select", events=hover + [tap(session_key, 2.7)]) is None
    pinned_title = seeded(out, gui, "title-pin", {"pins": {"local": [identity], "global": []}})
    assert displayed("title-pin", plugin=pinned_title)[0] > 0
    assert any(e.get("key") == "loom-unpin-" + identity for e in elements(out, "title-pin"))
    still = seeded(out, gui, "title-still", {"marquee": {"enabled": False}})
    assert displayed("title-still", plugin=still) is None
    assert displayed("title-reduced", reduced_motion=True) is None
    popup_key = "loom-popup-session-" + identity
    over = [key("e", cmd=True, shift=True), {"type": "move", "t": 1.4, "key": popup_key}]
    assert displayed("title-fits", events=over, target=popup_key)[:2] == (0, 0)

    def has_age(name):
        return any(
            "loom-session-" in row["path"] and re.fullmatch(r"now|\d+(?:m|h|d|mo)", row.get("text", ""))
            for row in elements(out, name)
        )

    assert not has_age("activity")
    timed = seeded(out, gui, "time", {"activityTime": {"shown": True}})
    run("time", fitted, plugin=timed)
    assert has_age("time")
    for mode in ["click", "off"]:
        plugin = seeded(out, gui, "preview-" + mode, {"agentPreview": {"mode": mode}})
        result = run(mode, hover, plugin=plugin)
        assert "loom-agent-open" not in result
        assert (mark in result) == (mode == "click")


def tool_reply(provider, payload):
    messages = payload["messages"]
    task = next(
        (
            text
            for text in ["First edit", "Second edit"]
            if any(m["role"] == "user" and text in str(m) for m in messages)
        ),
        None,
    )
    if not task:
        return None
    previous = sum(m["role"] == "tool" for m in messages)
    if previous >= 2:
        return None
    path = provider.checkout / "demo.txt"
    name = "read" if not previous else "write"
    args = {"path": str(path)}
    if previous and provider.replace:
        name = "edit"
        args.update({"oldString": "Original" if task == "First edit" else "First edit", "newString": task})
    elif previous:
        args["content"] = task + "\n"
    call = {
        "index": 0,
        "id": "call_" + str(previous),
        "type": "function",
        "function": {"name": name, "arguments": json.dumps(args)},
    }
    return [({"role": "assistant", "tool_calls": [call]}, None), ({}, "tool_calls")]


def live_activity(out, run, tap, key, request, url, repo, provider):
    file = repo / "demo.txt"

    def session(title):
        return request(
            "session",
            {
                "title": title,
                "location": {"directory": str(repo)},
                "model": {"id": "test", "providerID": "fixture"},
            },
        )["data"]["id"]

    parent = session("Review changes")
    child = request(
        "session",
        {
            "title": "Review helper",
            "parentID": parent,
            "model": {"id": "test", "providerID": "fixture"},
            "permissions": [{"action": "edit", "resource": "*", "effect": "ask"}],
        },
    )["data"]["id"]
    permission = f"session/{child}/permission"
    # A live child keeps Desktop's family request discovery active across launches.
    provider.replace = False
    file.write_text("Original\n")
    request(f"session/{child}/prompt", {"text": "First edit"})
    for _ in range(80):
        if request(permission)["data"]:
            break
        Event().wait(0.1)
    else:
        raise AssertionError("The child did not request edit permission")
    preview = [tap("loom-agent-" + parent, 2.1)]
    waiting = run("child-waiting", preview, live=(url, parent), at=3.1)
    assert "loom-child-" + child in waiting and waiting["loom-agent-open"]["label"] == "Open request"
    opened = preview + [tap("loom-agent-open", 2.8)]
    routed = run("child-open", opened, live=(url, parent), at=4.1)
    assert "perm-deny" in routed
    inbox_request = [key("i", 2.05, cmd=True, alt=True), key("Enter", 2.85)]
    assert "perm-deny" in run("child-inbox", inbox_request, live=(url, parent), at=4.2)
    once = (
        [tap("perm-once", 4.1)]
        if "perm-once" in routed
        else [tap("perm-options", 4.1), tap("popup-item-once", 4.7)]
    )
    answered = run("child-answer", opened + once, live=(url, parent), at=8.5, writes=True)
    assert not request(permission)["data"]
    assert file.read_text().strip() == "First edit"
    assert "perm-deny" not in answered and "loom-child-" + child not in answered

    def edit(first, second):
        Event().wait(1.6)
        for sid, text in [(first, "First edit"), (second, "Second edit")]:
            request("session/" + sid + "/prompt", {"text": text})
            for _ in range(60):
                if file.read_text().strip() == text:
                    break
                Event().wait(0.1)
            else:
                raise AssertionError((text, file.read_text(), request("session/" + sid)["data"].get("time")))

    def journey(name, events):
        provider.replace = name in ["compare", "move-edits"]
        file.write_text("Original\n")
        first, second = session("First editor"), session("Second editor")
        with ThreadPoolExecutor(max_workers=1) as pool:
            edits = pool.submit(edit, first, second)
            duration = {"shared": 4.2, "moved": 9}.get(name, 6.8)
            result = run(name, events(first, second), live=(url, first), at=duration)
            edits.result()
        return result, first, second

    result, _, _ = journey("shared", lambda a, b: [])
    assert "loom-overlap-" + str(repo) in result
    warning = result["loom-overlap-" + str(repo)]["rect"]
    assert warning[0] + warning[2] < result["loom-add-" + str(repo)]["rect"][0]
    assert len([e for e in elements(out, "shared") if "Agents edited" in e.get("text", "")]) == 1
    inbox = [key("i", 4.25, cmd=True, alt=True)]
    result, _, _ = journey("inbox", lambda a, b: inbox)
    assert len([e for e in elements(out, "inbox") if e.get("key", "").startswith("choice-overlap-")]) == 1
    result, a, b = journey("compare", lambda a, b: inbox + [key("Enter", 4.9)])
    assert all("loom-compare-move-" + sid in result for sid in [a, b])
    assert all("loom-compare-patch-" + sid in result for sid in [a, b])
    assert result["loom-compare-open-" + a]["rect"][0] < result["loom-compare-move-" + a]["rect"][0]
    assert result["loom-compare-changes"]["rect"][1] > result["loom-compare-move-" + b]["rect"][1]
    assert not any("Agents edited" in e.get("text", "") for e in elements(out, "compare"))
    assert any(e.get("text") == "Shared line numbers: 1" for e in elements(out, "compare"))

    def move(second):
        return [tap("loom-overlap-" + str(repo), 4.1), tap("loom-compare-move-" + second, 5.2)]

    result, a, b = journey("move-edits", lambda a, b: move(b))
    assert "popup-item-create" in result and file.read_text().strip() == "Second edit"
    destination = out / "refunds"
    option = next(
        k
        for k, row in result.items()
        if k and k.startswith("popup-item-") and row.get("label") == str(destination)
    )
    result, a, b = journey("moved", lambda a, b: move(b) + [tap(option, 5.9), key("Enter", 7)])
    assert request("session/" + b)["data"]["location"]["directory"] == str(destination)
    assert file.read_text().strip() == "Second edit" and not (destination / file.name).exists()
    assert "loom-overlap-" + str(repo) not in result
    result, a, b = journey(
        "preview", lambda a, b: [tap("loom-agent-" + b, 4.25), tap("loom-agent-files", 5.2)]
    )
    assert "loom-agent-open" in result
    assert any(e.get("text") == file.name for e in elements(out, "preview"))
    assert any(e.get("text") == "Last tool: write" for e in elements(out, "preview"))
    result, a, b = journey(
        "preview-changes", lambda a, b: [tap("loom-agent-" + b, 4.25), tap("loom-agent-changes", 5.3)]
    )
    assert "loom-agent-open" not in result
    assert "side-tab-opencode-worktree-sidebar-changes" in result

    held = session("Queued follow-up")
    path = "session/" + held
    request(path + "/prompt", {"text": "Keep this turn active"})
    assert provider.started.wait(10)

    def finish():
        try:
            Event().wait(2.3)
            request(path + "/prompt", {"text": "Check the result"})
            Event().wait(0.5)
            assert any(entry["type"] == "user" for entry in request(path + "/inbox")["data"])
        finally:
            provider.release.set()

    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(finish)
        result = run("finished", [tap("loom-agent-" + held, 1.65)], live=(url, held), at=8.5)
        pending.result()
    assert "loom-agent-open" in result and "loom-agent-" + held not in result
    assert any(e.get("text", "").startswith("Idle") for e in elements(out, "finished"))
    assert not request(path + "/inbox")["data"]
