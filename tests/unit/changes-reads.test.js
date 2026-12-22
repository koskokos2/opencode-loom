import { expect, test } from "bun:test"
import { changesReads } from "../../gui/changes-reads"

const binding = { directory: "/repo", sessionId: "one", tab: "changes" }
test("PR Changes can read only its bound GitHub diff; local Changes cannot request a PR", async () => {
  const calls = []
  const rpc = async (method, input) => {
    calls.push([method, input])
    return { files: [] }
  }
  const api = changesReads(rpc, { ...binding, tab: "changes/example/demo/17" }, () => true)
  const ref = { repo: "example/demo", number: 17 }
  await api.receive(read(1, "gitChanges"))
  await api.receive(read(2, "gitCommits"))
  await api.receive(read(3, "githubPrFiles", { ...ref, number: 18 }))
  await api.receive(read(4, "githubPrFiles", { ...ref, repo: "another/demo" }))
  await api.receive(read(5, "githubSetViewed", ref))
  await api.receive(read(6, "githubPrFiles", { ...ref, path: "untrusted" }))
  await changesReads(rpc, binding, () => true).receive(read(1, "githubPrFiles", ref))
  expect(calls).toEqual([["githubPrFiles", ref]])
})
const read = (id, method, input = {}) => ({
  kind: "read",
  sessionId: "one",
  id,
  method,
  input: { directory: "/repo", ...input },
})
const latest = {
  version: "v1",
  files: [
    { path: "new", oldPath: "old", staged: "R" },
    { path: "a.txt", unstaged: "?" },
  ],
}

function setup(answer = () => latest) {
  const sent = []
  const called = []
  const rpc = (method, input) => {
    called.push({ method, input })
    return Promise.resolve(answer(method, input))
  }
  const api = changesReads(rpc, binding, (reply) => {
    sent.push(reply)
    return true
  })
  return { ...api, sent, called }
}

test("only scoped reads can cross from Changes; file metadata comes from Git", async () => {
  const { receive, sent, called } = setup()
  const input = { path: "new", mode: "all", oldPath: "../elsewhere", untracked: true }
  await receive({ ...read(1, "gitChanges"), sessionId: "other" })
  await receive(read(1, "gitFileDiff", input))
  await receive(read(2, "gitChanges", { directory: "/elsewhere" }))
  await receive(read(3, "gitCommit"))
  await receive(read(4, "gitFetchPr"))
  await receive(read(5, "__proto__"))
  expect(called).toHaveLength(0)
  expect(sent).toHaveLength(5)
  expect(sent.every((result) => result.error)).toBe(true)
  await receive(read(6, "gitChanges", { since: "untrusted" }))
  await receive(read(6, "gitChanges"))
  await receive(read(7, "gitFileImage", { path: "hidden", mode: "all" }))
  await receive(read(8, "gitFileDiff", input))
  await receive(read(9, "gitFileImage", { path: "a.txt", mode: "unstaged", untracked: false }))
  expect(called).toEqual([
    { method: "gitChanges", input: { directory: "/repo" } },
    {
      method: "gitFileDiff",
      input: {
        directory: "/repo",
        path: "new",
        oldPath: "old",
        mode: "all",
        untracked: false,
        ignoreWhitespace: false,
      },
    },
    { method: "gitFileImage", input: { directory: "/repo", path: "a.txt", mode: "unstaged", untracked: true } },
  ])
})

test("only branch ranges and their own listed files can be read, and rewritten commits expire", async () => {
  let head = "b".repeat(40)
  const from = "a".repeat(40)
  const { receive, called, canOpen } = setup((method) =>
    method === "gitCommits" ? { head, from, commits: [{ sha: head }] } : latest,
  )
  const range = { from, to: head }
  const file = { ...range, mode: "range", path: "new" }
  await receive(read(1, "gitRangeFiles", range))
  await receive(read(2, "gitCommits", { head: "arbitrary" }))
  await receive(read(3, "gitFileDiff", file))
  await receive(read(4, "gitRangeFiles", { ...range, from: "other" }))
  await receive(read(5, "gitRangeFiles", range))
  expect(canOpen("new")).toBe(true)
  expect(canOpen("old")).toBe(false)
  await receive(read(6, "gitFileDiff", file))
  await receive(read(7, "gitFileImage", { ...file, path: "secret" }))
  await receive(read(8, "gitRangeFiles", { ...range, from: head + "^" }))
  head = "c".repeat(40)
  await receive(read(9, "gitCommits"))
  expect(canOpen("new")).toBe(false)
  await receive(read(10, "gitFileDiff", file))
  expect(called.map((c) => c.method)).toEqual([
    "gitCommits",
    "gitRangeFiles",
    "gitFileDiff",
    "gitRangeFiles",
    "gitFileDiff",
    "gitRangeFiles",
    "gitCommits",
  ])
  expect(called[0].input).toEqual({ directory: "/repo" })
  expect(called[2].input).toMatchObject({ ...file, oldPath: "old" })
})

test("editor targets expire with their working list, agent turn or binding", async () => {
  let files = [
    { path: "kept", unstaged: "M" },
    { path: "removed", staged: "D" },
  ]
  let turn = [
    { path: "edited", status: "M" },
    { path: "deleted", status: "D" },
  ]
  const bridge = changesReads(
    async () => ({ files }),
    binding,
    () => true,
    { turn: async () => turn },
  )
  expect(bridge.canOpen("kept")).toBe(false)
  await bridge.receive(read(1, "gitChanges"))
  await bridge.receive(read(2, "lastTurn"))
  expect(bridge.canOpen("kept")).toBe(true)
  expect(bridge.canOpen("edited")).toBe(true)
  for (const file of ["removed", "deleted", "other", "../kept"]) expect(bridge.canOpen(file)).toBe(false)
  files = [{ path: "second", unstaged: "?" }]
  turn = []
  await bridge.receive(read(3, "gitChanges"))
  await bridge.receive(read(4, "lastTurn"))
  expect(bridge.canOpen("kept")).toBe(false)
  expect(bridge.canOpen("edited")).toBe(false)
  expect(bridge.canOpen("second")).toBe(true)
  bridge.close()
  expect(bridge.canOpen("second")).toBe(false)
})

test("cancelled or closed requests cannot return stale data or authorize other reads", async () => {
  const slow = Promise.withResolvers()
  const { receive, close, sent, called } = setup(() => slow.promise)
  const first = receive(read(1, "gitChanges"))
  await receive({ kind: "cancel", sessionId: "one", id: 1 })
  slow.resolve(latest)
  await first
  expect(sent).toHaveLength(0)
  await receive(read(2, "gitFileDiff", { mode: "all", path: "new" }))
  expect(called).toHaveLength(1)
  const second = receive(read(3, "gitChanges"))
  close()
  await second
  await receive(read(4, "gitChanges"))
  expect(sent).toHaveLength(1)
  expect(called).toHaveLength(2)
})

test("requests remain bounded even if a client repeatedly cancels slow reads", async () => {
  const slow = Promise.withResolvers()
  const { receive, sent, called } = setup(() => slow.promise)
  const pending = []
  for (let id = 1; id <= 14; id++) {
    pending.push(receive(read(id, "gitChanges")))
    await receive({ kind: "cancel", sessionId: "one", id })
  }
  expect(called).toHaveLength(12)
  slow.resolve(latest)
  await Promise.all(pending)
  expect(sent.map((item) => item.id)).toEqual([13, 14])
})
