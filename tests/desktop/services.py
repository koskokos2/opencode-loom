"""Read-only test fixtures for Linear MCP and the linked PR lookup."""

import json
import re
import sys
from pathlib import Path
from threading import Event

link = "https://github.com/example/demo/pull/17"
answers = {
    "get_user": {"name": "Demo", "teams": [{"id": "team", "key": "DEMO", "name": "Demo team"}]},
    "list_cycles": [{"id": "cycle", "number": 3, "endsAt": "2099-01-01T00:00:00Z"}],
    "list_issues": {
        "issues": [
            {
                "id": "DEMO-1",
                "title": "Check checkout",
                "url": "https://linear.app/example/issue/DEMO-1",
                "status": "In progress",
                "statusType": "started",
                "updatedAt": "2026-10-01T00:00:01Z",
                "teamId": "team",
            }
        ]
    },
    "get_issue": {"attachments": [{"url": link}]},
}


def serve(request, root):
    method = request["method"]
    if method == "initialize":
        return {
            "protocolVersion": request["params"]["protocolVersion"],
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "linear", "version": "1.0"},
        }
    if method == "tools/list":
        # Keep the server pending until the first Sprint read has missed.
        for _ in range(160):
            if (root / "ready").exists():
                break
            Event().wait(0.05)
        return {
            "tools": [
                {
                    "name": name,
                    "description": name,
                    "annotations": {"readOnlyHint": True},
                    "inputSchema": {"type": "object", "properties": {}, "additionalProperties": True},
                }
                for name in answers
            ]
        }
    if method == "tools/call":
        name = request["params"]["name"]
        with (root / "calls").open("a") as log:
            print(name, file=log)
        return {"content": [{"type": "text", "text": json.dumps(answers[name])}]}
    if method == "ping":
        return {}
    return None


if sys.argv[1] == "gh":
    if (Path.home() / "github-failure").exists():
        print("GitHub unavailable", file=sys.stderr)
        sys.exit(1)
    query = next((arg for arg in sys.argv if arg.startswith("query=")), "")
    branches = re.findall(r'(b\d+): pullRequests\(headRefName: "feat/refunds"', query)
    lists = "mine: search(" in query
    if sys.argv[2:4] != ["api", "graphql"] or ("n0=17" not in sys.argv and not branches and not lists):
        sys.exit(1)
    pr = {
        "id": "PR_17",
        "number": 17,
        "title": "Demo PR",
        "url": link,
        "isDraft": False,
        "mergeStateStatus": "CLEAN",
        "reviewDecision": "APPROVED",
        "author": {"login": "reviewer"},
        "updatedAt": "2026-10-01T00:00:01Z",
        "headRefName": "test",
        "baseRefName": "main",
        "isCrossRepository": False,
        "state": "OPEN",
        "repository": {"nameWithOwner": "example/demo"},
        "comments": {"totalCount": 0},
        "reviewThreads": {"nodes": []},
    }
    if lists:
        pr["headRefName"] = "feat/refunds"
        failed = {**pr, "id": "PR_18", "title": "Failed PR", "number": 18, "url": link[:-2] + "18"}
        failed["commits"] = {"nodes": [{"commit": {"statusCheckRollup": {"state": "FAILURE"}}}]}
        mine = [pr, failed]
        rollup = Path.home() / "check-state"
        if rollup.exists():
            ci = {
                **pr,
                "id": "PR_19",
                "title": "Workflow",
                "number": 19,
                "headRefName": "ci",
                "url": link[:-2] + "19",
                "mergeStateStatus": "BLOCKED",
            }
            ci["commits"] = {"nodes": [{"commit": {"statusCheckRollup": {"state": rollup.read_text()}}}]}
            mine.append(ci)
        print(
            json.dumps(
                {
                    "data": {
                        "viewer": {"login": "test"},
                        "mine": {"nodes": mine},
                        "requested": {"nodes": []},
                    }
                }
            )
        )
    elif branches:
        pr["headRefName"] = "feat/refunds"
        print(
            json.dumps(
                {"data": {"viewer": {"login": "test"}, "r0": {alias: {"nodes": [pr]} for alias in branches}}}
            )
        )
    else:
        print(json.dumps({"data": {"p0": {"pullRequest": pr}}}))
else:
    for line in sys.stdin:
        msg = json.loads(line)
        if "id" not in msg:
            continue
        result = serve(msg, Path(sys.argv[2]))
        reply = {"jsonrpc": "2.0", "id": msg["id"]}
        if result is None:
            reply["error"] = {"code": -32601, "message": "Unknown method"}
        else:
            reply["result"] = result
        print(json.dumps(reply), flush=True)
