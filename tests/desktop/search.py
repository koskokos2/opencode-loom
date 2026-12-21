"""Search an isolated Desktop server with real indexed prompts, responses and summaries."""

from secrets import token_hex
from threading import Event
from time import time

from groups import plain_menu
from sidebar import elements, seeded


def conversation(request, folder, title, prompt, reply, summary):
    base = request("session", {"title": title, "location": {"directory": str(folder)}})["data"]
    model = {"providerID": "fixture", "id": "test"}
    info = {**base, "id": "ses_" + token_hex(13), "model": model, "title": title + " discussion"}
    at = int(time() * 1000) - 5000

    def message(kind, offset, **fields):
        return {
            "id": "msg_" + token_hex(13),
            "time": {"created": at + offset},
            "type": kind,
            **fields,
        }

    messages = [
        message("user", 0, text=prompt),
        message("assistant", 1, agent="build", model=model, content=[{"type": "text", "text": reply}]),
        message("compaction", 2, status="completed", reason="manual", summary=summary),
    ]
    messages[1]["time"]["completed"] = at + 2
    messages[1]["content"].append(
        {
            "type": "tool",
            "id": "call_demo",
            "name": "read",
            "time": {"created": at + 1, "ran": at + 1, "completed": at + 2},
            "state": {
                "status": "completed",
                "input": {},
                "content": [{"type": "text", "text": "tourmaline"}],
            },
        }
    )
    request(
        "experimental/session/import",
        {"info": info, "messages": messages, "location": {"directory": str(folder)}},
    )
    imported = request("session/" + info["id"])["data"]
    assert imported["location"]["directory"] == str(folder)
    return imported, messages


def check_search(out, run, tap, key, request, url, directories, second, gui):
    repo, refunds, storefront, _ = directories
    active = request("session", {"title": "Current checkout", "location": {"directory": str(repo)}})["data"]
    other, messages = conversation(
        request, storefront, "Cart", "Check moonstone inventory", "Use sapphire stock", "Quartz totals"
    )
    outside, _ = conversation(
        request, second, "Payment", "Check stock remaining", "Use agate inventory", "Opal totals"
    )
    assert outside["projectID"] != active["projectID"]
    path = "rpc/opencode-worktree-sidebar/sessionTextSearch"

    def find(query):
        return request(path, {"input": {"query": query, "scope": "all"}})["output"]

    for _ in range(30):
        result = find("moonsto")
        if result["results"]:
            break
        Event().wait(0.1)
    assert result["status"] == "ok"
    assert not find("moonsto ")["results"]
    assert not find("tourmaline")["results"]
    for i, word in enumerate(["moonsto", "sapphire", "quartz"]):
        hit = find(word)["results"][0]
        assert hit["sessionID"] == other["id"]
        assert hit["matches"][0]["messageID"] == messages[i]["id"]

    def search(name, query, events=(), history=False, **kwargs):
        start = [key("e", 0.8, cmd=True, shift=True)]
        if history:
            start.append(tap("loom-popup-messages", 1.15))
        rows = run(
            name,
            start + [{"type": "type", "t": 1.55, "text": query, "every": 0.015}, *events],
            live=(url, active["id"]),
            **kwargs,
        )
        return rows

    row = "loom-history-" + other["id"]
    excerpt = "loom-popup-history-" + other["id"]
    assert row in search("messages", "sapphire", history=True)
    assert excerpt in search("excerpt", "sapphire")
    assert excerpt not in search("whole-word", "moonsto ")
    pr = "loom-popup-pr-example/demo#17"
    assert pr in search("pr", "repo:demo branch:refunds pr:ready #17 @review", at=5)
    assert "loom-popup-pr-example/demo#18" in search("failed", "pr:failed #18")
    folder = search("folder", "has:changes branch:refunds", [key("Enter", 2.6)])
    assert "popup-item-since" in folder and "loom-popup-folder-" + str(refunds) in folder
    assert "popup-item-new" not in folder and "popup-item-more" not in folder
    ticket = "loom-popup-ticket-DEMO-1"
    assert ticket in search("ticket", "DEMO-1")
    ticket_menu = search("ticket-actions", "DEMO-1", [tap(ticket, 2.7, secondary=True)])
    assert ticket_menu["popup-item-copy"]["label"] == "Copy ticket link"
    assert "example/demo #17" in plain_menu(out, "ticket-actions")
    pr_menu = search("pr-actions", "pr:ready #17", [tap(pr, 2.7, secondary=True)])
    assert "popup-item-reader" in pr_menu and "popup-item-since" in pr_menu
    assert plain_menu(out, "pr-actions")[:2] == ["Since I last looked", "Open on GitHub"]
    hidden = seeded(out, gui, "hidden-team", {"sprintTeams": {"hidden": ["team"]}})
    assert ticket not in search("hidden-team", "DEMO-1", plugin=hidden)
    preview = [key("ArrowRight", 2.7)]
    shown = search("preview", "sapphire", preview, history=True)
    assert shown["loom-preview-" + other["id"]]["label"] == "Collapse"
    preview_left = shown["loom-history-preview-" + other["id"]]["rect"][0]
    assert preview_left == shown[row]["rect"][0] + 8
    assert any("moonstone inventory" in e.get("text", "") for e in elements(out, "preview"))
    collapsed = search("collapse-preview", "sapphire", preview + [key("Escape", 3.45)], history=True, at=4.3)
    assert row in collapsed and collapsed["loom-preview-" + other["id"]]["label"] == "Preview"
    menu = search("actions", "sapphire", [key("Enter", 2.8, shift=True)], history=True)
    assert "popup-item-reference" in menu
    labels = plain_menu(out, "actions")
    assert labels[:3] == ["Open", "Preview", "Reference in current session"]
    assert labels[-7:] == ["Rename", "Move", "Fork", "Changes", "Pin", "Pin globally", "Archive"], labels
    assert "popup-item-session" not in menu
    pinned = search(
        "history-pin",
        "sapphire",
        [tap(row, 2.7, secondary=True), tap("popup-item-global", 3.2), key(".", 3.9, cmd=True)],
        history=True,
        at=4.6,
    )
    assert row in pinned and pinned["popup-item-unpin"]["label"] == "Unpin globally"
    reference = run(
        "reference",
        [
            tap("prompt", 0.8),
            {"type": "type", "t": 1.0, "text": "Keep draft. "},
            key("Tab", 1.65, shift=True),
            tap("loom-popup-messages", 2.1),
            {"type": "type", "t": 2.45, "text": "sapphire"},
            key("Enter", 3.4, shift=True),
            tap("popup-item-reference", 3.9),
        ],
        live=(url, active["id"]),
        at=4.8,
    )
    assert "loom-history-filter" not in reference
    assert "Keep draft." in reference["prompt"]["text"] and messages[1]["id"] in reference["prompt"]["text"]
    check_scopes(search, tap, key, row, outside, out, gui)
    check_edges(search, tap, key, out, gui, request, outside)
    long, _ = conversation(
        request,
        refunds,
        "Labels",
        "Translate shipping labels",
        "Résumé 🚢 " * 1200 + "cinnabar",
        "Finish translation",
    )
    unicode_rows = search("unicode", "cinnabar", [key("ArrowRight", 2.8)], history=True, at=4.5)
    assert unicode_rows["loom-preview-" + long["id"]]["label"] == "Collapse"
    assert "loom-full-preview" in unicode_rows
    assert any(
        "Résumé" in e.get("text", "") and "cinnabar" in e["text"] and e["rect"][3] < 250
        for e in elements(out, "unicode")
    )
    full = search(
        "full-messages",
        "cinnabar",
        [key("ArrowRight", 2.75), tap("loom-full-preview", 3.7)],
        history=True,
        at=4.7,
    )
    assert full["loom-full-preview"]["label"] == "Show excerpts"
    assert any(
        "cinnabar" in e.get("text", "") and len(e["text"]) > 10000 for e in elements(out, "full-messages")
    )
    fork = request("session/" + other["id"] + "/fork", {})["data"]
    assert fork["fork"]["sessionID"] == other["id"]
    assert [r["sessionID"] for r in find("moonstone")["results"]] == [other["id"]]


def check_scopes(search, tap, key, row, outside, out, gui):
    alternate = "loom-history-" + outside["id"]
    payments = "loom-scope-" + outside["projectID"]
    both = search("both-projects", "stock", history=True)
    assert row in both and alternate in both and payments in both
    assert both["loom-scope-all"]["rect"][3] == 22
    assert both["loom-history-relevance"]["itemSelected"]
    sorted_rows = search("newest", "stock", [tap("loom-history-sort", 2.55)], history=True)
    assert sorted_rows["loom-history-sort"]["label"] == "Newest"
    assert sorted_rows["loom-history-sort"]["itemSelected"]
    again = search(
        "relevance",
        "stock",
        [tap("loom-history-sort", 2.55), tap("loom-history-relevance", 3.2)],
        history=True,
    )
    assert again["loom-history-relevance"]["itemSelected"] and row in again
    assert sorted_rows[alternate]["rect"][1] < sorted_rows[row]["rect"][1]
    current = search("current-project", "stock", [key("p", 2.4, alt=True)], history=True)
    assert row in current and alternate not in current and "loom-widen" in current
    # The server can add an extra project for the Linear helper. Walk back
    # from the second project instead of assuming the last project is ours.
    previous = search(
        "previous-project",
        "stock",
        [tap(payments, 2.35), key("p", 2.9, alt=True, shift=True)],
        history=True,
        at=4.5,
    )
    assert row in previous and alternate not in previous
    widen = search(
        "all-projects", "stock", [tap(payments, 2.45), tap("loom-widen", 3.45)], history=True, at=4.8
    )
    assert row in widen and alternate in widen and "loom-widen" not in widen
    reopen = search(
        "project-reset",
        "stock",
        [
            tap(payments, 2.35),
            key("w", 2.9, cmd=True),
            key("e", 3.5, cmd=True, shift=True),
            {"type": "type", "text": "stock", "t": 4.1},
        ],
        history=True,
        at=5.5,
    )
    assert row in reopen and alternate in reopen

    # Hold a real RPC reply until the next search has already returned.
    delayed = seeded(out, gui, "slow-search", {})
    rpc = delayed / "rpc.js"
    old = rpc.read_text()
    marker = "return reply.json.output"
    assert marker in old
    rpc.write_text(
        old.replace(
            marker,
            """
        if (method==="sessionTextSearch" && (input.query==="sapphire" || input.scope==="all" && input.query==="stock")) {
          await task.wait(1.1)
        }
        return reply.json.output""",
        )
    )
    late = search("late-project", "stock", [tap(payments, 2.1)], history=True, plugin=delayed, at=4.8)
    assert alternate in late and row not in late
    changed = search(
        "late-command",
        "sapphire",
        [key("a", 2.25, cmd=True), {"type": "type", "text": "> inbox", "t": 2.4}, key("Enter", 3.8)],
        plugin=delayed,
        at=4.8,
    )
    assert "loom-choice-filter" in changed and "loom-popup-filter" not in changed
    typed = search(
        "late-text",
        "sapphire",
        [
            key("a", 2.25, cmd=True),
            {"type": "type", "text": "agate", "t": 2.4},
        ],
        history=True,
        plugin=delayed,
        at=4.7,
    )
    assert alternate in typed and row not in typed


def check_edges(search, tap, key, out, gui, request, outside):
    unavailable = seeded(out, gui, "no-index", {})
    rpc = unavailable / "rpc.js"
    old = rpc.read_text()
    rpc.write_text(
        old.replace(
            "const reply = await",
            """
        if (method === "sessionTextSearch") return {status:"unavailable",results:[]}
        const reply = await""",
        )
    )
    missing = search("no-index", "sapphire", history=True, plugin=unavailable)
    assert "loom-history" not in missing
    assert missing["loom-history-copy-setting"]["label"] == "Copy setting"
    assert any("sqlite_fts" in e.get("text", "") for e in elements(out, "no-index"))
    # The context menu and the keyboard must target the same matching session.
    for action in ["Archive", "Unarchive"]:
        result = search(
            action.lower() + "-history",
            "agate",
            [
                tap("loom-history-" + outside["id"], 2.7, secondary=True)
                if action == "Archive"
                else key(".", 2.7, cmd=True),
                tap("popup-item-archive", 3.15),
            ],
            history=True,
            at=4.8,
        )
        assert "loom-history-filter" not in result
        assert "toast-action-0" in result
        archived = request("session/" + outside["id"])["data"]["time"].get("archived")
        assert bool(archived) == (action == "Archive")
