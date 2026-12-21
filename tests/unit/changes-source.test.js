import { expect, test } from "bun:test"
import { changesReads } from "../../gui/changes-reads"
import { localSource, sources, workingBase } from "../../gui/changes-source"
import { lastTurn, turnFiles } from "../../gui/changes-turn"
import { isTurn } from "../../src/changes-panel/page-state"

const binding = { directory: "session", sessionId: "session-1", tab: "changes/example/demo/17" }
test("Commits follows a matching PR target, then the saved checkout base, then Git defaults", () => {
  const pull = { branch: "topic", base: "next", baseSha: "a".repeat(40), state: "draft" }
  const data = { prs: new Map([["checkout", pull]]), git: new Map([["checkout", { branch: "topic" }]]) }
  const saved = [{ directory: "checkout", branch: "topic", base: "release" }]
  expect(workingBase(data, "checkout", undefined, saved)).toEqual({ base: "next", baseSha: pull.baseSha })
  expect(workingBase(data, "checkout", "", saved)).toBeUndefined()
  expect(workingBase(data, "checkout", "other", saved)).toBeUndefined()
  expect(workingBase(data, "other", "topic", saved)).toBeUndefined()
  pull.state = "merged"
  expect(workingBase(data, "checkout", "topic", saved)).toEqual({ base: "release" })
})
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
test("a missing or changed clone falls back to the verified GitHub review, never another PR", async () => {
  const saved = { list: [{ key: "session-1\nexample/demo#17", directory: "clone" }] }
  const ctx = {
    services: { Store: { Value: () => ({ Get: () => saved, Version: () => 0 }) } },
    CreateSignal: () => ({ Fire() {} }),
  }
  for (const failure of ["hidden", "fetch", "wrong PR"]) {
    const calls = []
    const data = {
      projects: () => [{ directories: ["clone"] }],
      prefs: { options: () => ({ hidden: new Set(failure === "hidden" ? ["clone"] : []) }) },
      async rpc(method) {
        calls.push(method)
        if (method === "gitFetchPr") return { ok: false }
        if (failure === "wrong PR") return { status: "ok", pr: { ...pr, number: 99 } }
        return get(method)
      },
    }
    const result = Promise.withResolvers()
    sources(ctx, data, () => {}).ready(binding, (source, detail) => result.resolve({ source, detail }))
    expect(await result.promise).toEqual({ source: undefined, detail: failure === "wrong PR" ? undefined : pr })
    expect(calls).toEqual(failure === "fetch" ? ["githubPullRequest", "gitFetchPr"] : ["githubPullRequest"])
  }
})
test("a local PR comparison requires the selected clone and matching head and base", async () => {
  const load = (rpc) => localSource(rpc, pr, "clone", () => true)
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
    pr,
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
    { source },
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
  expect(bridge.canOpen("file")).toBe(false)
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
