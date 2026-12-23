"""Run two edits against the same disposable file through the loopback provider."""

import json
import re
from concurrent.futures import ThreadPoolExecutor
from threading import Event

from sidebar import elements, option, seeded


def check_activity(out, run, tap, key, menu, gui):
    fitted = menu("side")
    initial = run("activity", fitted)
    session_key = next(
        k
        for k, row in initial.items()
        if k and k.startswith("loom-session-") and "Migrate config" in row["label"]
    )
    identity = session_key.removeprefix("loom-session-")
    counts = seeded(out, gui, "activity-counts", {"stripStyle": {"by": "counts"}})
    single = run("single-count", fitted + [tap("loom-only-waiting", 1.45)], plugin=counts)
    assert "loom-clear-only" not in single and "tile cache" in single["title-button"]["label"]
    grouped = fitted + [tap("loom-only-running", 1.45)]
    assert "loom-clear-only" in run("grouped-count", grouped, plugin=counts)
    switched = run("count-switch", grouped + [tap("loom-only-waiting", 2)], plugin=counts)
    assert "loom-clear-only" not in switched and "tile cache" in switched["title-button"]["label"]
    hover = fitted + [{"type": "move", "t": 1.4, "key": session_key}]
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
    away = {"type": "move", "t": 1.5, "x": 500, "y": 500}
    again = [*hover, away, {"type": "move", "t": 1.6, "key": session_key}]
    assert displayed("title-again", 3.3, events=again)[0] > 0
    pinned_title = seeded(out, gui, "title-pin", {"pins": {"local": [identity], "global": []}})
    assert displayed("title-pin", plugin=pinned_title)[0] > 0
    assert any(e.get("key") == "loom-unpin-" + identity for e in elements(out, "title-pin"))
    still = seeded(out, gui, "title-still", {"marquee": {"enabled": False}})
    assert displayed("title-still", plugin=still) is None
    assert displayed("title-reduced", reduced_motion=True) is None
    popup_key = "loom-popup-session-" + identity
    over = [key("e", cmd=True, shift=True), {"type": "move", "t": 1.4, "key": popup_key}]
    # A name that fits stays out of the sweep, whose opposing slides would make its letters shimmer.
    assert displayed("title-fits", events=over, target=popup_key) is None

    def has_age(name):
        return any(
            "loom-session-" in row["path"] and re.fullmatch(r"now|\d+(?:m|h|d|mo)", row.get("text", ""))
            for row in elements(out, name)
        )

    assert not has_age("activity")
    timed = seeded(out, gui, "time", {"activityTime": {"shown": True}})
    run("time", fitted, plugin=timed)
    assert has_age("time")


def background_reply(provider, messages):
    if any(m["role"] == "tool" for m in messages):
        return None
    command = f"while [ ! -e {provider.stop} ]; do sleep 0.2; done"
    arguments = json.dumps({"command": command, "background": True})
    call = {
        "index": 0,
        "id": "call_background",
        "type": "function",
        "function": {"name": "shell", "arguments": arguments},
    }
    return [({"role": "assistant", "tool_calls": [call]}, None), ({}, "tool_calls")]


def check_background(out, run, request, url, provider, session):
    """The agent's turn is over, but the command it started isn't."""
    provider.stop = out / "stop-background"
    sid = session("Watch the build")

    def running():
        jobs = request("experimental/job?status=running")["data"]
        return any(job["sessionID"] == sid for job in jobs)

    def idle():
        time = request("session/" + sid)["data"]["time"]
        return time.get("idle", 0) > time.get("busy", 0)

    def wait(ready, problem):
        for _ in range(100):
            if ready():
                return
            Event().wait(0.1)
        raise AssertionError((problem, request("session/" + sid)["data"]))

    try:
        request(f"session/{sid}/prompt", {"text": "Leave a command running"})
        wait(lambda: running() and idle(), "The background command didn't start")
        during = run("background", [], live=(url, sid), at=5)
        assert during["loom-jump-" + sid]["label"].endswith("Watch the build")
        assert running() and idle()
    finally:
        provider.stop.touch()
    wait(lambda: not running() and idle(), "The background command didn't end")
    assert "loom-jump-" + sid not in run("background-ended", [], live=(url, sid), at=5)


def check_waiting(request, provider, file, session, remote):
    """A request from before the window opened marks its session, whichever server the window uses."""
    provider.replace = False
    file.write_text("Original\n")
    held = session("Edit the plan", permissions=[{"action": "edit", "resource": "*", "effect": "ask"}])
    path = f"session/{held}/permission"
    request(f"session/{held}/prompt", {"text": "First edit"})
    for _ in range(80):
        if pending := request(path)["data"]:
            break
        Event().wait(0.1)
    else:
        raise AssertionError("The session did not request edit permission")
    remote(held, session("Read the plan"))
    request(f"{path}/{pending[0]['id']}/reply", {"decision": "reject"})


def tool_reply(provider, payload):
    messages = payload["messages"]
    if any(m["role"] == "user" and "Leave a command running" in str(m) for m in messages):
        return background_reply(provider, messages)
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


def live_activity(out, run, tap, key, request, url, repo, provider, remote):
    file = repo / "demo.txt"

    def session(title, **options):
        return request(
            "session",
            {
                "title": title,
                "location": {"directory": str(repo)},
                "model": {"id": "test", "providerID": "fixture"},
                **options,
            },
        )["data"]["id"]

    check_background(out, run, request, url, provider, session)
    check_waiting(request, provider, file, session, remote)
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
    inbox_request = [key("i", 2.05, cmd=True, alt=True), key("Enter", 2.85)]
    routed = run("child-inbox", inbox_request, live=(url, parent), at=4.2)
    assert "perm-deny" in routed
    once = (
        [tap("perm-once", 4.3)]
        if "perm-once" in routed
        else [tap("perm-options", 4.3), tap("popup-item-once", 4.9)]
    )
    answered = run("child-answer", inbox_request + once, live=(url, parent), at=8.5, writes=True)
    assert not request(permission)["data"]
    assert file.read_text().strip() == "First edit"
    assert "perm-deny" not in answered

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
            result = run(name, events(first, second), live=(url, first), at=duration, exact=True)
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
    assert option(result, "New worktree") and file.read_text().strip() == "Second edit"
    destination = out / "refunds"
    choice = option(result, destination.name)
    result, a, b = journey("moved", lambda a, b: move(b) + [tap(choice, 5.9), key("Enter", 7)])
    assert request("session/" + b)["data"]["location"]["directory"] == str(destination)
    assert file.read_text().strip() == "Second edit" and not (destination / file.name).exists()
    assert "loom-overlap-" + str(repo) not in result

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
        run("finished", [], live=(url, held), at=8.5, exact=True)
        pending.result()
    row = next(e for e in elements(out, "finished") if e.get("key") == "loom-session-" + held)
    assert not any(
        e["path"].startswith(row["path"] + "/") and re.fullmatch(r"\d+[smh](?: \d+[sm])?", e.get("text", ""))
        for e in elements(out, "finished")
    )
    assert not request(path + "/inbox")["data"]
