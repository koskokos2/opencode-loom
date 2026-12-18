import { expect, test } from "bun:test"
import { changesReads } from "../../gui/changes-reads"

const binding = { directory: "/repo", sessionId: "one", tab: "changes" }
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
