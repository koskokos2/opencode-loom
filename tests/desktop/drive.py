"""Replay a live script through Desktop's inspector, acting as soon as the app is ready.

`--script` runs every event at a fixed second. Here those seconds are the longest a step waits: it goes ahead once its
element exists and neither the window nor the server has changed for a moment. A slow machine gets longer to show it.
"""

import ctypes
import json
import subprocess
import sys
from threading import Timer
from time import monotonic, sleep

STEP_QUIET = 0.35
END_QUIET = 0.7
# On a starved machine nothing changes for a while either, so each second of quiet also takes this many looks.
LOOKS_PER_SECOND = 20
LATE_SECONDS = 10
# A child that runs longer, such as an MCP server, isn't work to wait for.
BUSY_SECONDS = 3
VIEWER = "loom-changes-embed"
VIEWER_LOADING = "loom-changes-start"


def children(pid):
    """Processes a server is running, such as git, gh and hooks."""
    if sys.platform == "darwin":
        found = (ctypes.c_int * 256)()
        count = ctypes.CDLL(None).proc_listchildpids(pid, found, ctypes.sizeof(found))
        return set(found[: max(0, count)])
    result = subprocess.run(["pgrep", "-P", str(pid)], capture_output=True, text=True, check=False)
    return set(map(int, result.stdout.split()))


class Window:
    def __init__(self, process, server, sample):
        self.process = process
        self.server = server
        self.started = dict.fromkeys(children(server) if server else (), float("-inf"))
        # Only for windows with the diff viewer, whose page the inspector can't see into.
        self.sample = sample
        self.pictures = []
        self.count = 0
        self.revision = None
        self.rows = {}
        self.screen = None
        self.change()

    def change(self):
        self.changed = monotonic()
        self.looks = 0

    def quiet(self, seconds):
        return monotonic() - self.changed >= seconds and self.looks >= seconds * LOOKS_PER_SECOND

    def call(self, method, **params):
        self.count += 1
        request = {"jsonrpc": "2.0", "id": self.count, "method": method, "params": params}
        self.process.stdin.write(json.dumps(request) + "\n")
        self.process.stdin.flush()
        line = self.process.stdout.readline()
        if not line:
            raise RuntimeError(f"Desktop closed before {method}")
        reply = json.loads(line)
        if "error" in reply:
            raise RuntimeError(f"{method}: {reply['error']['message']}")
        return reply["result"]

    def look(self):
        """Note when the window last changed. A blinking caret or turning spinner doesn't count."""
        self.looks += 1
        now = monotonic()
        if self.server and any(
            now - self.started.setdefault(child, now) < BUSY_SECONDS for child in children(self.server)
        ):
            self.change()
        if self.sample:
            self.call("snap", path=str(self.sample))
            picture = hash(self.sample.read_bytes())
            self.sample.unlink()
            # A caret alternates between two pictures.
            if picture not in self.pictures:
                self.change()
                self.pictures = [*self.pictures[-1:], picture]
        revision = self.call("windows")["windows"][0]["revision"]
        if revision == self.revision:
            return
        self.revision = revision
        rows = self.call("tree")["tree"]["elements"]
        self.rows = {row.get("key"): row for row in rows}
        screen = [[row.get(k) for k in ("key", "text", "label", "rect", "focused")] for row in rows]
        if screen != self.screen:
            self.screen = screen
            self.change()

    def drawn(self):
        """The viewer stays transparent until its page has drawn."""
        return self.rows.get(VIEWER, {}).get("opacity") == 1

    def wait(self, longest, quiet, ready=lambda: True, shown=lambda: True, missing=""):
        """Until the window is `ready` and quiet, or `longest` has passed. Never without what has to be `shown`."""
        self.change()
        started = self.changed
        while True:
            self.look()
            now = monotonic()
            if shown() and (now - started >= longest or (ready() and self.quiet(quiet))):
                return
            if now - started > longest + LATE_SECONDS:
                raise RuntimeError(f"script: no element with {missing}")
            sleep(0.03)

    def play(self, events):
        previous = 0
        for event in events:
            # A scroll names a point, so `after` tells it which element to wait for.
            key = event.get("key") or event.get("after")
            self.wait(
                event["t"] - previous,
                STEP_QUIET,
                # Without a key, a point in a window with a viewer is a place on its page.
                ready=lambda: self.drawn() or not self.sample or "x" not in event,
                shown=lambda: key is None or key in self.rows,
                missing=f'key "{key}"',
            )
            self.call("input", event={k: v for k, v in event.items() if k != "after"})
            previous = event["t"]
        return previous

    def finish(self, longest, until):
        self.wait(
            longest,
            0 if until else END_QUIET,
            ready=lambda: VIEWER_LOADING not in self.rows,
            shown=lambda: until is None or any(until in (row[1] or "") for row in self.screen),
            missing=f'text "{until}"',
        )


def replay(command, case, env, events, at, server, until=None, viewer=False):
    with (case / "desktop.log").open("w") as log:
        process = subprocess.Popen(
            [*command, "--inspect-socket", "stdin"],
            env=env,
            cwd=case,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=log,
            text=True,
        )
    # A window that hangs would block the next reply forever.
    limit = Timer(at + LATE_SECONDS * (len(events) + 2), process.kill)
    limit.start()
    try:
        window = Window(process, server, case / "sample.png" if viewer else None)
        window.finish(at - window.play(events), until)
        window.call("snap", path=str(case / "shot.png"))
        tree = window.call("tree")["tree"]
        (case / "tree.json").write_text(json.dumps(tree, ensure_ascii=False))
        window.call("quit", confirm=True)
        code = process.wait(LATE_SECONDS)
    finally:
        limit.cancel()
        if process.poll() is None:
            process.kill()
            process.wait()
    return code, (case / "desktop.log").read_text()
