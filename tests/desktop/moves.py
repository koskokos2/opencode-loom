"""Hold a model response so a real server step stays active during a Desktop move."""

import json
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Thread

from sidebar import option


def model(settings):
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            assert self.path.endswith("/chat/completions") and payload["model"] == "test"
            if "Keep this turn active" in str(payload["messages"]):
                self.server.started.set()
                assert self.server.release.wait(40)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            reply = [({"role": "assistant", "content": "Done"}, None), ({}, "stop")]
            if hasattr(self.server, "checkout"):
                from activity import tool_reply

                reply = tool_reply(self.server, payload) or reply
            for delta, finish in reply:
                event = {
                    "id": "chatcmpl-test",
                    "model": "test",
                    "object": "chat.completion.chunk",
                    "created": 1,
                    "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
                }
                self.wfile.write(f"data: {json.dumps(event)}\n\n".encode())
            self.wfile.write(b"data: [DONE]\n\n")

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.started = Event()
    server.release = Event()
    Thread(target=server.serve_forever, daemon=True).start()
    settings["mcp"] = {"servers": {}}
    settings["model"] = "fixture/test"
    settings["providers"] = {
        "fixture": {
            "name": "Local fixture",
            "package": "@opencode/ai/providers/openai-compatible",
            "settings": {"baseURL": f"http://127.0.0.1:{server.server_port}/v1", "apiKey": "test"},
            "models": {
                "test": {
                    "modelID": "test",
                    "capabilities": {"tools": True, "input": ["text"], "output": ["text"]},
                    "limit": {"context": 32768, "output": 4096},
                }
            },
        }
    }
    return server


def popup_actions(run, tap, key, active, target):
    search = [key("e", 1.15, cmd=True, shift=True), {"type": "type", "t": 1.65, "text": target["title"]}]
    for case, event in [
        ("popup-actions", tap("loom-popup-session-" + target["id"], 2.4, secondary=True)),
        ("popup-key", key("Enter", 2.4, shift=True)),
    ]:
        result = run(case, search + [event], live=active, width=680)
        assert "popup-item-move" in result and "loom-popup-session-" + target["id"] in result
    cancelled = run(
        "cancel-popup-move",
        search + [key("Enter", 2.4, shift=True), tap("popup-item-move", 2.9), key("Escape", 3.4)],
        live=active,
        width=680,
        at=4.5,
    )
    assert "loom-popup-filter" in cancelled and "plugin-prompt-card" not in cancelled
    marked = run(
        "popup-mark", search + [key("Enter", 2.4, shift=True), tap("popup-item-read", 2.95)], live=active
    )
    assert "loom-jump-" + target["id"] in marked and "loom-popup-filter" in marked


def check_moves(out, run, tap, key, directories, git, request, url, provider):
    repo, other, target, removed = directories
    session = request(
        "session",
        {
            "title": "Move during reply",
            "location": {"directory": str(repo)},
            "model": {"id": "test", "providerID": "fixture"},
        },
    )["data"]
    path = "session/" + session["id"]
    active = (url, session["id"])
    actions = [
        tap("loom-filter-options", 1.3, secondary=True),
        tap("popup-item-session", 1.7),
        tap("popup-item-move", 2.1),
    ]
    choices = run("targets", actions, live=active)

    def move(folder):
        # Keep the dialog open while the other window changes the checkout.
        return actions + [tap(option(choices, folder.name), 4.5)]

    def location():
        return request(path)["data"]["location"]["directory"]

    def queued():
        return [
            row["payload"]["location"]["directory"]
            for row in request(path + "/inbox")["data"]
            if row["type"] == "move"
        ]

    def shows(name, text):
        elements = json.loads((out / name / "tree.json").read_text())["elements"]
        return any(text in e.get("text", "") for e in elements)

    (repo / "local.txt").write_text("Unsaved work")
    request(path + "/prompt", {"text": "Keep this turn active"})
    assert provider.started.wait(10), request(path)
    try:
        run("queued", move(target), live=active, at=5.8)
        assert location() == str(repo) and queued() == [str(target)], (location(), queued())
        assert shows("queued", "Session will move after this step")
        run("duplicate", move(other), live=active, at=5.8)
        assert queued() == [str(target)], queued()
        assert shows("duplicate", "A move is already queued")
    finally:
        provider.release.set()
    moved = run("delivered", live=active)
    assert location() == str(target) and not queued()
    assert (repo / "local.txt").read_text() == "Unsaved work" and not (target / "local.txt").exists()
    assert moved["loom-session-" + session["id"]]["rect"][1] > moved["loom-dir-" + str(target)]["rect"][1]
    request(path + "/move", {"directory": str(repo)})
    fork = [*actions[:2], tap("popup-item-fork", 2.1)]
    prompts = run("fork-choices", fork, live=active)
    prompt = option(prompts, "Keep this turn active")
    assert option(prompts, "Whole conversation") < prompt
    run("fork-prompt", fork + [tap(prompt, 3)], live=active, at=6, writes=True)
    assert shows("fork-prompt", "Keep this turn active")
    copy = next(
        row for row in request("session?limit=20")["data"] if row.get("fork", {}).get("sessionID") == session["id"]
    )
    assert not request("session/" + copy["id"] + "/message")["data"]

    def during(name, change):
        def external():
            Event().wait(3.7)
            change()

        with ThreadPoolExecutor(max_workers=1) as pool:
            changed = pool.submit(external)
            rows = run(name, move(removed), live=active, at=6.2, exact=True)
            changed.result()
        assert shows(name, "Session action failed")
        return rows

    during("source-changed", lambda: request(path + "/move", {"directory": str(other)}))
    assert location() == str(other)
    assert shows("source-changed", "The session moved")
    request(path + "/move", {"directory": str(repo)})
    rows = during("deleted", lambda: git("worktree", "remove", "--force", str(removed)))
    assert location() == str(repo) and not removed.exists()
    assert shows("deleted", "Could not move the session") and "loom-dir-" + str(removed) not in rows
    created = run(
        "new-tree", actions + [tap(option(choices, "New worktree"), 2.6), key("Enter", 3.2)], live=active, at=6.5
    )
    new = location()
    assert new not in [str(d) for d in directories] and "loom-dir-" + new in created
    assert (repo / "local.txt").read_text() == "Unsaved work"
