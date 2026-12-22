"""Keep the sidebar's place through actions, searches and layout changes."""

import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event

from sidebar import seeded


def session(folder, i):
    return "loom-session-ses_" + str(folder * 9 + i).zfill(24)


def directory(folder):
    return f"loom-dir-/demo/project-{folder:02}"


def wheel(t, dy, x=125):
    return {"type": "scroll", "t": t, "x": x, "y": 441, "dy": dy, "dur": 0.2}


def positions(rows, prefix="loom-"):
    _, top, _, height = rows[prefix + "rows"]["rect"]
    return {
        k: row["rect"][1] - top
        for k, row in rows.items()
        if k
        and k.startswith((prefix + "session-", prefix + "dir-"))
        and top <= row["rect"][1] <= top + height - row["rect"][3]
    }


def long_fixture(out, fixture):
    data = json.loads(fixture.read_text())
    sample = data["sessions"][0]
    for n in range(180):
        data["sessions"].append(
            {
                **sample,
                "id": "ses_" + str(n).zfill(24),
                "title": f"F{n // 9:02} task {n % 9}",
                "location": {"directory": f"/demo/project-{n // 9:02}"},
                "time": {k: v - (n + 1) * 1000 for k, v in sample["time"].items()},
            }
        )
    path = out / "scroll.json"
    path.write_text(json.dumps(data))
    return path


def check_scroll(out, run, tap, key, gui, fixture):
    source = long_fixture(out, fixture)
    plugin = seeded(out, gui, "scroll", {"sidebar-layout": "sessions"})

    def shot(name, events, at):
        return run("scroll-" + name, events, "sessions", plugin=plugin, source=source, fixture_at=at)

    def menu(target, item):
        return [tap(target, 2.4, secondary=True), tap("popup-item-" + item, 2.9)]

    def search(text):
        return [tap("loom-filter", 2.4), {"type": "type", "text": text, "t": 2.6}]

    # Open a session, then scroll until it's above or below the window.
    opened = [wheel(0.5, -1500), tap(session(5, 1), 1.1)]
    above = opened + [wheel(1.6, -370)]
    below = opened + [wheel(1.6, 1000)]
    for side, start, folder in [("above", above, 8), ("below", below, 2)]:
        before = positions(shot(side, start, 2.3))
        assert session(5, 1) not in before
        top = min(before, key=before.get)
        for name, events in [
            ("fold", [tap(directory(folder), 2.4)]),
            ("more", [tap(f"loom-extend-/demo/project-{folder:02}", 2.4)]),
            ("pin", menu(session(folder, 2), "local")),
            ("pin-global", menu(session(folder, 2), "global")),
            ("hide", menu(directory(folder), "hide")),
        ]:
            after = positions(shot(f"{name}-{side}", start + events, 3.7))
            assert session(5, 1) not in after, name
            assert abs(after[top] - before[top]) < 1, (name, side, top, before[top], after.get(top))

    # Desktop anchors its first visible row. Pinning that row must not take
    # the list with it, but at the top a new first row stays in view.
    before = positions(shot("top-row", above, 2.3))
    first, second = sorted(before, key=before.get)[:2]
    after = positions(shot("top-row-pinned", above + menu(first, "global"), 3.7))
    assert first not in after and abs(after[second] - before[first]) < 1
    after = positions(shot("pinned-at-top", menu(session(0, 1), "global"), 3.7))
    assert abs(after[session(0, 1)]) < 1

    # These replace or remove the list. Allow one row for partial rows.
    before = positions(shot("place", above, 2.3))
    middle = sorted(before, key=before.get)[len(before) // 2]
    for name, events in [
        ("search", search("F0") + [key("Escape", 3.4)]),
        ("no-results", search("zzzz") + [key("Escape", 3.4)]),
        ("layout", [key("l", 2.4, cmd=True, alt=True), key("l", 3.2, cmd=True, alt=True)]),
        (
            "resize",
            [
                {"type": "resize", "t": 2.4, "dur": 0.2, "dh": -455, "dw": 0},
                {"type": "resize", "t": 3.1, "dur": 0.2, "dh": 455, "dw": 0},
            ],
        ),
    ]:
        after = positions(shot("return-" + name, above + events, 4.5))
        assert abs(after[middle] - before[middle]) <= 45, (name, before[middle], after.get(middle))

    # Moving to a session still brings it into view.
    results = positions(shot("results", above + search("F12"), 3.4))
    assert abs(results[directory(12)]) < 1 and session(12, 0) in results
    found = positions(shot("open-result", above + search("F12 task 3") + [key("Enter", 3.4)], 4.5))
    assert session(12, 3) in found
    mark = next(k for k in shot("marks", [], 1) if k and k.startswith("loom-jump-"))
    row = mark.replace("loom-jump-", "loom-session-")
    for name, events in [("jump", []), ("jump-again", [tap(mark, 1.1), wheel(1.6, 1500)])]:
        assert row in positions(shot(name, events + [tap(mark, 2.4)], 3.2))
    expanded = [wheel(0.5, -1500), tap("loom-extend-/demo/project-07", 1.1), wheel(1.6, -560)]
    less = positions(shot("less", expanded + [tap("loom-reduce-/demo/project-07", 2.4)], 3.2))
    assert directory(7) in less

    # Sessions keeps its own place and shows the open session each time.
    popup = opened + [key("e", 2.4, cmd=True, shift=True), wheel(3.1, 1500, 600)]
    current = session(5, 1).replace("loom-", "loom-popup-")
    assert current not in positions(shot("popup-away", popup, 3.6), "loom-popup-")
    fold = tap(directory(0).replace("loom-", "loom-popup-"), 4.2)
    moved = opened + [key("e", 2.4, cmd=True, shift=True), wheel(3.1, 680, 600)]
    before = positions(shot("popup-before", moved, 3.9), "loom-popup-")
    if fold["key"] in before:
        after = positions(shot("popup-fold", moved + [fold], 5), "loom-popup-")
        assert current not in after and abs(after[fold["key"]] - before[fold["key"]]) < 1
    again = popup + [key("Escape", 3.6), key("e", 4, cmd=True, shift=True)]
    assert current in positions(shot("popup-again", again, 4.8), "loom-popup-")


def check_live_scroll(out, run, tap, gui, folder, above, create, request, url):
    """Archive a session, then add and move others from outside the window."""
    rows = [create(folder, f"Scroll {i:02}") for i in range(45)]
    plugin = seeded(out, gui, "live-scroll", {"sidebar-layout": "side", "perFolder": {"count": 0}})
    # The open session heads its folder, out of view once scrolled.
    current = rows[-1]["id"]

    def shot(name, events, at):
        return positions(run("live-" + name, events, plugin=plugin, live=(url, current), at=at))

    away = [wheel(2.5, -700)]
    before = shot("scrolled", away, 4.2)
    listed = [k for k in sorted(before, key=before.get) if k.startswith("loom-session-")]
    assert "loom-session-" + current not in before and len(listed) > 8
    target = listed[4]
    identity = target.removeprefix("loom-session-")
    archive = tap("loom-archive-" + identity, 3.2)
    move = {"type": "move", "key": target, "t": 3}
    after = shot("archived", [*away, move, archive], 5.5)
    assert request("session/" + identity)["data"]["time"].get("archived")
    assert target not in after and abs(after[listed[0]] - before[listed[0]]) < 1

    def outside():
        Event().wait(3.6)
        for i in range(3):
            create(above, f"Outside {i}")

    before = shot("place", away, 4.2)
    first = min(before, key=before.get)
    with ThreadPoolExecutor(max_workers=1) as executor:
        change = executor.submit(outside)
        after = shot("outside", away, 7)
        change.result()
    assert abs(after[first] - before[first]) < 1, (before[first], after.get(first))
