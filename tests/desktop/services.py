"""Linear MCP and GitHub fixtures. Only the isolated review test can switch branches."""

import base64
import json
import re
import subprocess
import sys
import time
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
    head = Path.home() / "review-head"
    diff_head = Path.home() / "diff-head"
    # A push that lands a while after Desktop first reads the PR.
    diff_next = Path.home() / "diff-next"
    if diff_next.exists():
        started = Path.home() / "diff-next-at"
        if not started.exists() and "reviewThreads" in " ".join(sys.argv):
            started.write_text(str(time.time()))
        if started.exists() and time.time() - float(started.read_text()) > 10:
            diff_head.write_text(diff_next.read_text())
    if sys.argv[2:4] == ["api", "repos/example/demo/pulls/17"]:
        print(diff_head.read_text() if diff_head.exists() else "a" * 40)
        sys.exit()
    if sys.argv[2:4] == ["api", "repos/example/demo/pulls/17/files?per_page=100&page=1"]:
        with (Path.home() / "pr-diffs").open("a") as log:
            print("example/demo#17", file=log)
        if (Path.home() / "diff-head").exists():
            print(
                json.dumps(
                    [
                        {
                            "filename": "cache.ts",
                            "status": "added",
                            "additions": 120,
                            "deletions": 0,
                            "patch": "@@ -0,0 +1,120 @@\n"
                            + "".join(f"+export const size{i} = {i}\n" for i in range(1, 121)),
                        }
                    ]
                )
            )
            sys.exit()
        print(
            json.dumps(
                [
                    {
                        "filename": "review.ts",
                        "status": "modified",
                        "additions": 1,
                        "deletions": 1,
                        "patch": "@@ -1 +1 @@\n-export const limit = 40\n+export const limit = 80\n",
                    }
                ]
            )
        )
        sys.exit()
    if head.exists() and sys.argv[2:4] == ["pr", "checkout"]:
        assert Path.cwd().resolve().is_relative_to(Path.home().resolve())
        assert sys.argv[4:] == ["17", "--repo", "example/demo", "--branch", "contributor/test"]
        with (Path.home() / "checkouts").open("a") as log:
            print(Path.cwd(), file=log)
        subprocess.run(["git", "switch", "-c", "contributor/test", head.read_text().strip()], check=True)
        sys.exit()
    if (Path.home() / "github-failure").exists():
        print("GitHub unavailable", file=sys.stderr)
        sys.exit(1)
    query = next((arg for arg in sys.argv if arg.startswith("query=")), "")
    if diff_head.exists():
        marks = Path.home() / "viewed-log"
        if "viewerViewedState" in query:
            state = (
                "VIEWED" if marks.exists() and marks.read_text().splitlines()[-1] == "viewed" else "UNVIEWED"
            )
            files = {
                "nodes": [{"path": "cache.ts", "viewerViewedState": state}],
                "pageInfo": {"hasNextPage": False, "endCursor": None},
            }
            print(json.dumps({"data": {"repository": {"pullRequest": {"files": files}}}}))
            sys.exit()
        if "markFileAsViewed(input" in query:
            assert "id=PR_17" in sys.argv and "path=cache.ts" in sys.argv
            with marks.open("a") as file:
                print("unviewed" if "unmarkFileAsViewed" in query else "viewed", file=file)
            print("{}")
            sys.exit()
        if sys.argv[2:4] == ["api", "repos/example/demo/pulls/17/comments"]:
            (Path.home() / "line-comment").write_text(json.dumps(sys.argv[2:]))
            print("{}")
            sys.exit()
    writes = Path.home() / "comment-test"
    thread_state = Path.home() / "thread-state"
    if thread_state.exists() and "p0: repository(" in query and "reviewThreads(" in query:
        turns = [{"id": "first", "viewerDidAuthor": True}, {"id": "reply", "viewerDidAuthor": False}]
        thread = {"isResolved": thread_state.read_text() == "resolved", "comments": {"nodes": turns}}
        print(json.dumps({"data": {"p0": {"pullRequest": {"reviewThreads": {"nodes": [thread]}}}}}))
        sys.exit()
    decisions = Path.home() / "decision-test"
    scenario = decisions.read_text() if decisions.exists() else ""
    if scenario:

        def action(kind, payload=None):
            with (Path.home() / "decisions-log").open("a") as log:
                print(json.dumps([kind, sys.argv[2:]]), file=log)
            print(json.dumps(payload or {}))
            sys.exit()

        if "states:[PENDING]" in query:
            nodes = (
                [{"viewerDidAuthor": True, "databaseId": 99, "commit": {"oid": "a" * 40}}]
                if scenario == "pending"
                else []
            )
            sha = "b" * 40 if scenario == "stale" else "a" * 40
            print(
                json.dumps(
                    {
                        "data": {
                            "repository": {"pullRequest": {"headRefOid": sha, "reviews": {"nodes": nodes}}}
                        }
                    }
                )
            )
            sys.exit()
        if sys.argv[2:5] == ["api", "-X", "POST"]:
            action("review")
        if sys.argv[2:5] == ["api", "-X", "PUT"]:
            action("merge", {"merged": True} if scenario == "merge" else {})
        if sys.argv[2:5] == ["api", "-X", "DELETE"]:
            action("delete")
        if sys.argv[2:4] == ["run", "rerun"]:
            action("rerun")
        if sys.argv[2:4] in [["pr", "close"], ["pr", "reopen"]]:
            action(sys.argv[3])
        if "markPullRequestReadyForReview(input" in query:
            action("ready")
        if "updatePullRequestBranch(input" in query:
            action("update")
    if writes.exists():

        def record(kind, body=""):
            with (Path.home() / "writes").open("a") as log:
                print(json.dumps([kind, body]), file=log)
            print("{}")
            sys.exit()

        body = next((arg[5:] for arg in sys.argv if arg.startswith("body=")), "")
        if sys.argv[2:4] == ["api", "repos/example/demo/contents/cache.ts?ref=test"]:
            content = (
                b"// cache\nold\n" if not (Path.home() / "changed-line").exists() else b"// cache\nchanged\n"
            )
            print(
                json.dumps(
                    {
                        "type": "file",
                        "encoding": "base64",
                        "sha": "b" * 40,
                        "content": base64.b64encode(content).decode(),
                    }
                )
            )
            sys.exit()
        if sys.argv[2:6] == ["api", "-X", "PUT", "repos/example/demo/contents/cache.ts"]:
            fields = dict(arg.split("=", 1) for arg in sys.argv[7::2])
            assert fields["sha"] == "b" * 40 and fields["branch"] == "test"
            record("suggestion", base64.b64decode(Path(fields["content"][1:]).read_text()).decode())
        if sys.argv[2:4] == ["api", "repos/example/demo/issues/17/comments"]:
            if (Path.home() / "deny").exists():
                (Path.home() / "deny").unlink()
                sys.exit("Posting denied")
            record("comment", body)
        if sys.argv[2:4] == ["api", "repos/example/demo/pulls/17/comments/2/replies"]:
            record("reply", body)
        if "unresolveReviewThread(input" in query:
            assert "id=thread5" in sys.argv
            record("reopen")
        if "resolveReviewThread(input" in query:
            assert "id=thread2" in sys.argv
            if thread_state.exists():
                thread_state.write_text("resolved")
            record("resolve")
        if "node(id: $id)" in query and "IssueComment" in query:
            assert "id=sample" in sys.argv
            print(json.dumps({"data": {"node": {"__typename": "IssueComment", "body": writes.read_text()}}}))
            sys.exit()
        if "updateIssueComment(input" in query:
            assert "id=sample" in sys.argv
            writes.write_text(body)
            record("edit", body)
        if "deleteIssueComment(input" in query:
            assert "id=sample" in sys.argv
            record("delete")

    def comment(index, author="reviewer"):
        return {
            "id": f"reply{index}",
            "databaseId": index,
            "author": {"login": author},
            "createdAt": f"2026-09-01T00:00:{index:02d}Z",
            "body": f"Discussion item {index}.",
            "url": f"https://github.com/example/demo/pull/17#discussion_r{index}",
        }

    if "comments=older" in sys.argv:
        if (Path.home() / "fail-page").exists():
            (Path.home() / "fail-page").unlink()
            sys.exit("API rate limit exceeded")
        with (Path.home() / "older-reads").open("a") as log:
            print("older", file=log)
        print(json.dumps({"data": {"repository": {"pullRequest": {"comments": {"nodes": [comment(1)]}}}}}))
        sys.exit()
    if "before=earlier" in sys.argv:
        print(json.dumps({"data": {"node": {"comments": {"nodes": [comment(2, "test"), comment(3)]}}}}))
        sys.exit()
    branches = re.findall(r'(b\d+): pullRequests\(headRefName: "feat/refunds"', query)
    lists = "search(query: $q," in query
    statuses = "nodes(ids: $ids)" in query
    details = "viewerDefaultMergeMethod" in query
    if "query($owner: String!" in query and "changedFiles" not in query and "additions" in query:
        summary = {
            "id": "PR_17",
            "number": 17,
            "title": "Early header",
            "url": link,
            "isDraft": False,
            "state": "OPEN",
            "createdAt": "2026-10-01T00:00:00Z",
            "updatedAt": "2026-10-01T00:00:01Z",
            "headRefName": "test",
            "baseRefName": "main",
            "additions": 12,
            "deletions": 3,
            "body": "Early description",
            "author": {"login": "reviewer"},
            "headRefOid": diff_head.read_text() if diff_head.exists() else "a" * 40,
            "isCrossRepository": False,
        }
        if (Path.home() / "diff-branch").exists():
            summary["headRefName"] = (Path.home() / "diff-branch").read_text()
        if (Path.home() / "diff-base").exists():
            summary["baseRefOid"] = (Path.home() / "diff-base").read_text()
        print(
            json.dumps({"data": {"viewer": {"login": "test"}, "repository": {"pullRequest": summary}}})
        )
        sys.exit()
    if details and (Path.home() / "slow-details").exists():
        time.sleep(15)
    lookup = head.exists() and "pullRequest(number: $number)" in query
    if sys.argv[2:4] != ["api", "graphql"] or (
        not lookup and "n0=17" not in sys.argv and not branches and not lists and not details and not statuses
    ):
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
    if head.exists():
        pr.update(isCrossRepository=True, headRepositoryOwner={"login": "contributor"})
        if lookup and not details:
            print(json.dumps({"data": {"repository": {"pullRequest": pr}}}))
            sys.exit()
        if lists and "sort:updated-desc" in " ".join(sys.argv):
            print(json.dumps({"data": {"search": {"nodes": [pr]}}}))
            sys.exit()
    if details:
        if (Path.home() / "fail-once").exists():
            (Path.home() / "fail-once").unlink()
            print("API rate limit exceeded", file=sys.stderr)
            sys.exit(1)
        number = int(next(field[7:] for field in sys.argv if field.startswith("number=")))
        name = next(field[5:] for field in sys.argv if field.startswith("name="))
        link = f"https://github.com/example/{name}/pull/{number}"
        pr.update(
            number=number,
            id=f"PR_{number}",
            url=link,
            title="Second repository"
            if name == "second"
            else "Demo PR"
            if number == 17
            else f"Example {number}",
            body="Review **cache limits** for the next release.",
            headRefOid=head.read_text().strip() if head.exists() else "a" * 40,
            createdAt=pr["updatedAt"],
            additions=10,
            deletions=3,
            changedFiles=2,
            comments={
                "nodes": [
                    {
                        "id": "sample",
                        "body": "Please check the limit.",
                        "author": {"login": "reviewer"},
                        "createdAt": pr["updatedAt"],
                        "url": link,
                    }
                ]
            },
            reviews={"nodes": []},
        )
        if (Path.home() / "dashboard").exists() and name == "demo" and number == 17:
            pr.update(
                reviewDecision="REVIEW_REQUIRED",
                mergeStateStatus="BLOCKED",
                latestOpinionatedReviews={
                    "nodes": [
                        {
                            "author": {"login": "guest"},
                            "state": "APPROVED",
                            "authorCanPushToRepository": False,
                        },
                        {
                            "author": {"login": "maintainer"},
                            "state": "APPROVED",
                            "authorCanPushToRepository": True,
                            "onBehalfOf": {
                                "nodes": [{"name": "Platform", "combinedSlug": "example/platform"}]
                            },
                        },
                    ]
                },
                dismissals={
                    "nodes": [{"previousReviewState": "APPROVED", "review": {"author": {"login": "former"}}}]
                },
                reviewRequests={
                    "nodes": [
                        {
                            "asCodeOwner": True,
                            "requestedReviewer": {"name": "Storage", "combinedSlug": "example/storage"},
                        },
                        {"requestedReviewer": {"login": "maintainer"}},
                        {"requestedReviewer": {"login": "former"}},
                    ]
                },
            )
            pr["comments"]["pageInfo"] = {"hasPreviousPage": True, "startCursor": "older"}

            def thread(index, resolved):
                first = comment(index, "test")
                return {
                    "id": f"thread{index}",
                    "path": "cache.ts",
                    "line": index,
                    "originalLine": index,
                    "startLine": None,
                    "originalStartLine": None,
                    "isOutdated": False,
                    "isResolved": resolved,
                    "head": {"nodes": [first]},
                    "comments": {
                        "nodes": [comment(index + 2)],
                        "totalCount": 2 if resolved else 3,
                        "pageInfo": {"startCursor": "earlier"},
                    },
                }

            pr["reviewThreads"]["nodes"] = [thread(2, False), thread(5, True)]
            if (Path.home() / "avatars").exists():
                photo = "https://avatars.githubusercontent.com/u/1?s=40&v=4"
                pr["author"]["avatarUrl"] = photo
                pr["latestOpinionatedReviews"]["nodes"][0]["author"]["avatarUrl"] = photo
                pr["reviewThreads"]["nodes"][0]["head"]["nodes"][0]["author"]["avatarUrl"] = photo
            if writes.exists():
                if (Path.home() / "suggestion").exists():
                    pr["headRefOid"] = (Path.home() / "suggestion").read_text().strip()
                    pr["reviewThreads"]["nodes"][0]["head"]["nodes"][0].update(
                        body="```suggestion\nreplacement\n```",
                        diffHunk="@@ -1,2 +1,2 @@\n // cache\n old",
                        author={"login": "reviewer"},
                    )
                pr["comments"]["nodes"][0].update(
                    author={"login": "test"},
                    body=writes.read_text(),
                    viewerCanUpdate=True,
                    viewerCanDelete=True,
                )
            arriving = Path.home() / "reply-on-refresh"
            if (Path.home() / "new-reply").exists() or (arriving.exists() and arriving.read_text()):
                latest = pr["reviewThreads"]["nodes"][0]["comments"]["nodes"][0]
                latest.update(createdAt="2099-01-01T00:00:00Z", url=link + "#discussion_r999", id="incoming")
            if arriving.exists():
                arriving.write_text("loaded")
            if (Path.home() / "long-reader").exists():
                pr["body"] = (
                    "> [!WARNING]\n> Test the expiry path.\n\nSee @reviewer, #17 and a12bc34.\n\n- [x] Basic checks\n- [ ] Verify expiry\n\n`@literal #111`"
                )
                count = 60 if (Path.home() / "insert").exists() else 48
                pr["comments"] = {
                    "nodes": [
                        {
                            **comment(1),
                            "id": f"item{i}",
                            "body": f"Review comment {i}. Check the cache expiry time.",
                        }
                        for i in range(60 - count, 60)
                    ]
                }
                pr["reviewThreads"]["nodes"] = [thread(i, False) for i in range(2, 40)]
                if (Path.home() / "avatars").exists():
                    for item in pr["comments"]["nodes"][1:]:
                        item["author"]["avatarUrl"] = photo
                    for item in pr["reviewThreads"]["nodes"]:
                        item["head"]["nodes"][0]["author"]["avatarUrl"] = photo
                for item in pr["reviewThreads"]["nodes"][22:]:
                    item["path"] = "lib/expiry.ts"
                    item["head"]["nodes"][0]["path"] = "lib/expiry.ts"
                first = pr["reviewThreads"]["nodes"][0]["head"]["nodes"][0]
                first.update(
                    body="Use a smaller limit.\n```suggestion\nconst limit = 40\n```",
                    diffHunk="@@ -1,2 +1,2 @@\n // Cache\n-const limit = 60\n+const limit = 80",
                )
                if (Path.home() / "markdown-edges").exists():
                    pr.update(
                        baseRefName="release",
                        body="[![Badge](https://github.com/user-attachments/assets/demo)](https://github.com/example/demo/issues/42)\n\n[bad](javascript:alert)\n\n```unclosed\n#123",
                    )
        if (Path.home() / "diff-head").exists():
            pr["headRefOid"] = (Path.home() / "diff-head").read_text()
            if (Path.home() / "diff-branch").exists():
                pr["headRefName"] = (Path.home() / "diff-branch").read_text()
            if (Path.home() / "diff-base").exists():
                pr["baseRefOid"] = (Path.home() / "diff-base").read_text()
            if pr["reviewThreads"]["nodes"]:
                pr["reviewThreads"]["nodes"][0]["line"] = 70
        if scenario:
            pr.update(
                viewerCanUpdateBranch=True,
                viewerCanClose=True,
                viewerCanReopen=True,
                state="CLOSED" if scenario == "closed" else "OPEN",
                isDraft=scenario == "draft",
                mergeable="MERGEABLE",
                mergeStateStatus="BEHIND" if scenario == "behind" else "CLEAN",
                reviewDecision="APPROVED",
                reviewRequests={"nodes": []},
                latestOpinionatedReviews={"nodes": []},
                dismissals={"nodes": []},
            )
            if scenario == "checks":
                job = {
                    "__typename": "CheckRun",
                    "name": "Verify",
                    "databaseId": 34,
                    "status": "COMPLETED",
                    "conclusion": "FAILURE",
                    "detailsUrl": "https://github.com/example/demo/actions/runs/56/job/34",
                    "startedAt": "2026-01-01T00:00:00Z",
                    "completedAt": "2026-01-01T00:01:06Z",
                    "checkSuite": {"workflowRun": {"databaseId": 56}},
                }
                passing = {
                    **job,
                    "name": "Lint",
                    "databaseId": 35,
                    "conclusion": "SUCCESS",
                    "detailsUrl": None,
                }
                pr["commits"] = {
                    "nodes": [
                        {
                            "commit": {
                                "statusCheckRollup": {
                                    "state": "FAILURE",
                                    "contexts": {"nodes": [job, passing]},
                                }
                            }
                        }
                    ]
                }
        with (Path.home() / "detail-reads").open("a") as log:
            print(number, file=log)
        print(
            json.dumps(
                {
                    "data": {
                        "viewer": {"login": "test"},
                        "repository": {
                            "viewerPermission": "WRITE" if writes.exists() or scenario else "READ",
                            "squashMergeAllowed": bool(scenario),
                            "mergeCommitAllowed": bool(scenario),
                            "rebaseMergeAllowed": bool(scenario),
                            "pullRequest": pr,
                        },
                    }
                }
            )
        )
    elif lists or statuses:
        pr["headRefName"] = "feat/refunds"
        failed = {**pr, "id": "PR_18", "title": "Failed PR", "number": 18, "url": link[:-2] + "18"}
        failed["commits"] = {"nodes": [{"commit": {"statusCheckRollup": {"state": "FAILURE"}}}]}
        mine = [pr, failed]
        requested = []
        if (Path.home() / "dashboard").exists():
            requested = [
                {
                    **pr,
                    "id": "PR_21",
                    "number": 21,
                    "url": link[:-2] + "21",
                    "title": "Review cache limits",
                    "headRefName": "feat/limits",
                    "updatedAt": "2026-11-02T00:00:01Z",
                }
            ]
            for i in range(22, 48):
                mine.append(
                    {
                        **pr,
                        "id": f"PR_{i}",
                        "number": i,
                        "url": link[:-2] + str(i),
                        "title": f"Example {i}",
                        "headRefName": f"review/{i}",
                        "isDraft": i == 22,
                        "mergeStateStatus": "CLEAN" if i == 23 else "BLOCKED",
                        "updatedAt": "2026-11-01T00:00:01Z",
                    }
                )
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
        if statuses:
            wanted = [arg[6:] for arg in sys.argv if arg.startswith("ids[]=")]
            print(
                json.dumps({"data": {"nodes": [item for item in mine + requested if item["id"] in wanted]}})
            )
            sys.exit()
        if "mine: search(" not in query:
            rows = requested if any("review-requested:@me" in arg for arg in sys.argv) else mine
            with (Path.home() / "list-reads").open("a") as log:
                print("mine" if rows is mine else "requested", file=log)
            print(json.dumps({"data": {"viewer": {"login": "test"}, "search": {"nodes": rows}}}))
            sys.exit()
        print(
            json.dumps(
                {
                    "data": {
                        "viewer": {"login": "test"},
                        "mine": {"nodes": mine},
                        "requested": {"nodes": requested},
                    }
                }
            )
        )
    elif branches:
        pr["headRefName"] = "feat/refunds"
        if thread_state.exists():
            pr["mergeStateStatus"] = "BLOCKED"
            pr["reviewThreads"]["nodes"] = [{"isResolved": thread_state.read_text() == "resolved"}]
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
