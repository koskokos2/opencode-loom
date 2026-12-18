import { expect, test } from "bun:test"
import { changesReads } from "../../gui/changes-reads"
import { localSource } from "../../gui/changes-source"
import { lastTurn, turnFiles } from "../../gui/changes-turn"
import { isTurn } from "../../src/changes-panel/page-state"

const binding = { directory: "session", sessionId: "session-1", tab: "changes/example/demo/17" }
const pr = {
  repo: "example/demo",
  number: 17,
  base: "main",
  branch: "feature",
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
}
const commits = { from: "c".repeat(40), head: pr.headSha, baseSha: pr.baseSha, commits: [{ sha: pr.headSha }] }
const get = async (method) =>
  ({ githubPullRequest: { status: "ok", pr }, gitFetchPr: { ok: true, head: pr.headSha }, gitCommits: commits })[method]
test("a local PR comparison requires the selected clone and matching head and base", async () => {
  const load = (rpc) => localSource(rpc, binding, "clone", () => true)
  await expect(load(async (m) => (m === "gitFetchPr" ? { ok: true, head: "different" } : get(m)))).rejects.toThrow(
    "revision",
  )
  await expect(load(async (m) => (m === "gitCommits" ? { ...commits, baseSha: "different" } : get(m)))).rejects.toThrow(
    "commits",
  )
  let active = true
  const cancelled = await localSource(
    async (m) => {
      active = false
      return get(m)
    },
    binding,
    "clone",
    () => active,
  )
  expect(cancelled).toBeUndefined()
  const source = await load(get)
  const calls = []
  const replies = []
  const bridge = changesReads(
    async (method, input) => {
      calls.push([method, input])
      return { files: [{ path: "file" }] }
    },
    binding,
    (r) => {
      replies.push(r)
      return true
    },
    source,
  )
  let id = 0
  const read = (method, input) =>
    bridge.receive({
      kind: "read",
      sessionId: binding.sessionId,
      id: ++id,
      method,
      input: { directory: "clone", ...input },
    })
  await read("gitChanges")
  await read("gitCommits", { head: "other" })
  await read("gitCommits", { head: pr.headSha, directory: "session" })
  await read("gitFetchPr", pr)
  await read("lastTurn")
  expect(replies.every((r) => r.error)).toBe(true)
  await read("gitCommits", { head: pr.headSha })
  expect(replies.at(-1).value).toEqual(commits)
  const range = { from: commits.from, to: commits.head }
  await read("gitRangeFiles", range)
  await read("gitFileDiff", { ...range, path: "file", mode: "unstaged" })
  await read("gitFileDiff", { ...range, path: "file", mode: "range" })
  expect(calls.map(([m]) => m)).toEqual(["gitRangeFiles", "gitFileDiff"])
  expect(calls[1][1]).toMatchObject({ directory: "clone", ...range, path: "file" })
})
test("last turn ignores truncation markers and cannot read another routed session", async () => {
  const json = {
    data: [
      { file: "file", patch: "+ok", status: "added", additions: 1 },
      { more: true, file: "more", patch: "" },
      null,
    ],
  }
  const files = turnFiles(json)
  expect(files).toEqual([{ path: "file", patch: "+ok", status: "A", added: 1, deleted: 0 }])
  expect(isTurn(files)).toBe(true)
  expect(isTurn(json.data)).toBe(false)
  const calls = []
  const ctx = {
    services: {
      Sessions: { Routed: () => ({ id: "one", serverId: "local" }) },
      Server: {
        EncodeUri: encodeURIComponent,
        RequestAsync: async (...args) => {
          calls.push(args)
          return { ok: true, json }
        },
      },
    },
  }
  await expect(lastTurn(ctx, "other")).rejects.toThrow("Session")
  expect(await lastTurn(ctx, "one")).toEqual(files)
  expect(calls).toEqual([["GET", "/api/session/one/diff?context=20", undefined, { server: "local" }]])
})
