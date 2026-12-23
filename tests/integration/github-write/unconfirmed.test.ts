import { describe, expect, test } from "bun:test"
import { unconfirmed } from "../../../src/github/unconfirmed"
import { fakeGh, ghCalls, type GhRule } from "../../support/fake-gh"
import {
  approvePullRequest,
  commentPullRequest,
  commentPullRequestLines,
  mergePullRequest,
  replyReviewThread,
  requestChanges,
  rerunChecks,
  resolveReviewThread,
  setPullRequestState,
} from "../../support/seams"
import { SHA, usePlugin } from "./helpers"

usePlugin()

/** Ends `gh` before it answers, as the timeout does. */
const stopped = { run: "kill -KILL $PPID" }
const lost: [string, Omit<GhRule, "args">][] = [
  ["gh is stopped", stopped],
  ["the connection drops", { code: 1, stderr: 'Post "https://api.github.com/x": read: connection reset by peer' }],
  ["GitHub answers with a server error", { code: 1, stderr: "gh: Server Error (HTTP 502)" }],
]
const review: GhRule = {
  args: ["graphql"],
  json: { data: { repository: { pullRequest: { headRefOid: SHA, reviews: { nodes: [] } } } } },
}
const lines = { repo: "acme/web", number: 7, commitId: SHA, path: "a.ts", line: 2, side: "RIGHT" as const, body: "Hi" }

describe("a write GitHub may have accepted", () => {
  test.each(lost)("isn't reported as failed or sent twice when %s", async (_name, reply) => {
    for (const write of [
      () => commentPullRequest("acme/web", 7, "Hi"),
      () => replyReviewThread("acme/web", 7, 3, "Hi"),
      () => commentPullRequestLines(lines),
    ]) {
      fakeGh([{ args: [], ...reply }])
      const { ok, output } = await write()
      expect(ok).toBe(false)
      expect(output).toContain("may have been posted")
      expect(unconfirmed(output)).toBe(true)
      expect(ghCalls()).toHaveLength(1)
    }
    for (const write of [
      () => approvePullRequest("acme/web", 7, SHA),
      () => requestChanges("acme/web", 7, "Split this", SHA),
    ]) {
      fakeGh([review, { args: [], ...reply }])
      expect(unconfirmed((await write()).output)).toBe(true)
      expect(ghCalls()).toHaveLength(2)
    }
    fakeGh([{ args: [], ...reply }])
    expect(unconfirmed((await resolveReviewThread("thread", true)).output)).toBe(true)
    expect(unconfirmed((await setPullRequestState("acme/web", 7, "closed", "Bye")).output)).toBe(true)
  })

  test.each([
    "read tcp 192.0.2.2:51000->192.0.2.1:443: read: operation timed out",
    "http2: client connection lost",
    "http2: server sent GOAWAY and closed the connection",
    "write tcp 192.0.2.2:51000->192.0.2.1:443: use of closed network connection",
    "read tcp 192.0.2.2:51000->192.0.2.1:443: read: network is down",
  ])("isn't reported as failed after %s", async (reason) => {
    fakeGh([{ args: [], code: 1, stderr: `Post "https://api.github.com/x": ${reason}` }])
    expect(unconfirmed((await commentPullRequest("acme/web", 7, "Hi")).output)).toBe(true)
  })

  test("still fails when the request never left, or GitHub refused it", async () => {
    for (const stderr of [
      "error connecting to api.github.com\ncheck your internet connection",
      'Post "https://api.github.com/x": dial tcp 192.0.2.1:443: i/o timeout',
      'Post "https://api.github.com/x": dial tcp: lookup api.github.com: no such host',
      'Post "https://api.github.com/x": proxyconnect tcp: EOF',
      'Post "https://api.github.com/x": Proxy Authentication Required',
      'Post "https://api.github.com/x": net/http: TLS handshake timeout',
      'Post "https://api.github.com/x": tls: failed to verify certificate: x509: certificate has expired',
      'Get "https://api.github.com/x": read: connection reset by peer',
      "gh: Validation Failed (HTTP 422)",
    ]) {
      fakeGh([{ args: [], code: 1, stderr }])
      expect(await commentPullRequest("acme/web", 7, "Hi")).toEqual({ ok: false, output: stderr })
    }
  })

  test("a re-run is uncertain only once its own request left", async () => {
    const lostReplies = [
      "read tcp 192.0.2.2:1->192.0.2.1:443: read: operation timed out",
      "http2: client connection lost",
    ]
    for (const reason of lostReplies) {
      fakeGh([{ args: [], code: 1, stderr: `failed to rerun: Post "https://api.github.com/x": ${reason}` }])
      expect(unconfirmed((await rerunChecks({ repo: "acme/web", job: 5 })).output)).toBe(true)
      expect(unconfirmed((await rerunChecks({ repo: "acme/web", runs: [11] })).output)).toBe(true)
    }
    for (const stderr of [
      'failed to get run: Get "https://api.github.com/x": read: connection reset by peer',
      "failed to get job: HTTP 502: Bad Gateway (https://api.github.com/x)",
      'failed to rerun: Post "https://api.github.com/x": dial tcp 192.0.2.1:443: i/o timeout',
      "failed to rerun: HTTP 403: This workflow is already running",
    ]) {
      fakeGh([{ args: [], code: 1, stderr }])
      expect(await rerunChecks({ repo: "acme/web", runs: [11] })).toEqual({ ok: false, output: stderr })
    }
  })

  test("one re-run that may have started makes them all uncertain", async () => {
    fakeGh([
      { args: ["11"], code: 1, stderr: "run 11 is still in progress" },
      { args: ["12"], ...stopped },
    ])
    const { output } = await rerunChecks({ repo: "acme/web", runs: [11, 12] })
    expect(unconfirmed(output)).toBe(true)
    expect(output).toContain("run 11 is still in progress")
  })
})

describe("a merge GitHub may have made", () => {
  const MERGE = "repos/acme/web/pulls/7/merge"
  const request = {
    repo: "acme/web",
    number: 7,
    sha: SHA,
    method: "squash" as const,
    branch: "feature/login",
    deleteBranch: true,
  }
  const calls = () => ghCalls().map(({ args }) => args.find((arg) => arg.startsWith("repos/")) ?? args[0])

  test("awaits confirmation when gh is stopped, without another try or deleting the branch", async () => {
    fakeGh([{ args: [], ...stopped }])
    expect(await mergePullRequest(request)).toMatchObject({ ok: true, pending: "pending" })
    expect(calls()).toEqual([MERGE])
  })

  test("awaits confirmation when the asynchronous endpoint doesn't answer", async () => {
    fakeGh([
      { args: [MERGE], code: 1, stderr: "gh: use the asynchronous merge endpoint (HTTP 405)" },
      { args: [], ...stopped },
    ])
    expect(await mergePullRequest(request)).toMatchObject({ ok: true, pending: "pending" })
    expect(calls()).toEqual([MERGE, `${MERGE}-async`])
  })

  test("awaits confirmation when the PR can't be read after a server error", async () => {
    fakeGh([
      { args: [MERGE], code: 1, stderr: "gh: Server Error (HTTP 502)" },
      { args: [], code: 1, stderr: "gh: Server Error (HTTP 502)" },
    ])
    expect(await mergePullRequest(request)).toMatchObject({ ok: true, pending: "pending" })
    expect(calls()).toEqual([MERGE, "pr", "api"])
  })

  test("says when deleting the merged branch wasn't confirmed", async () => {
    fakeGh([
      { args: [MERGE], json: { merged: true } },
      { args: ["DELETE"], ...stopped },
    ])
    expect(await mergePullRequest(request)).toEqual({
      ok: true,
      output: "Merged, but GitHub didn't confirm deleting the branch.",
    })
  })
})
