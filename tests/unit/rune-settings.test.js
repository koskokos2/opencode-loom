import { expect, test } from "bun:test"
import { updatePrompt } from "../../gui/prompt-settings"
import { prompts } from "../../gui/generated/settings-text"
import { EDITABLE_PROMPTS } from "../../gui/generated/prompts"
import { diagnostics } from "../../gui/settings"
import { loomRpc } from "../../gui/rpc"
import { disposable } from "../../gui/tab-retention"
import { decodeStore } from "../../gui/stores"
import { restoreTarget } from "../../gui/panel-history"
import { fileIndex } from "../../gui/pr-files"
import { sessionChord } from "../../gui/picker-keys"

test("Sessions delegates only supported single chords to composing search fields", () => {
  for (const label of ["⇧⌘E", "Ctrl+Shift+E"]) expect(sessionChord(label)).toBe("mod+Shift+e")
  for (const label of ["⌥⇧⌘J", "Ctrl+Alt+Shift+J", "Ctrl+Shift+Alt+J"])
    expect(sessionChord(label)).toBe("mod+Shift+alt+j")
  expect(sessionChord("⌥⌘S")).toBe("mod+alt+s")
  for (const label of [null, "", "⌘F", "Ctrl+K Ctrl+E", "⇧⌘F6", "Shift+E", "Ctrl+1"])
    expect(sessionChord(label)).toBeUndefined()
})

test("legacy single PR panels retain their own session target and selected tab", () => {
  const strip = { session: "one", ids: ["pr", "changes"], selected: "pr" }
  const target = { session: "one", repo: "Owner/Repo", number: 17 }
  const restored = restoreTarget(strip, [{ ...target, session: "two", number: 4 }, target])
  expect(restored).toEqual({ session: "one", ids: ["pr/owner/repo/17", "changes"], selected: "pr/owner/repo/17" })
  expect(restoreTarget(restored, [target])).toBe(restored)
  expect(restoreTarget(strip, [{ ...target, repo: "../repo" }])).toBe(strip)
  expect(restoreTarget(strip, [{ ...target, session: "two" }])).toBe(strip)
})

test("thread navigation separates matching basenames and skips replies", () => {
  expect(fileIndex([{}, { path: "a/test" }, {}, { path: "b/test" }, { path: "a/test" }])).toEqual([
    { path: "a/test", index: 1, count: 2 },
    { path: "b/test", index: 3, count: 1 },
  ])
})

test("every editable prompt keeps its original default and resets independently", () => {
  for (const { key, vars } of EDITABLE_PROMPTS) {
    for (const name of vars) expect(prompts[key]).toContain(`{{${name}}}`)
    const other = { key: "future", text: "unrelated" }
    const next = updatePrompt([other, { key, text: "old" }], key, "replacement")
    expect(next).toEqual([other, { key, text: "replacement", base: prompts[key] }])
    for (const reset of ["  ", prompts[key]]) expect(updatePrompt(next, key, reset)).toEqual([other])
    expect(() => updatePrompt(next, key, "x".repeat(8001))).toThrow()
  }
})

test("diagnostics use only counts and timing even after transport failure", async () => {
  let now = 10
  const rpc = loomRpc(
    {
      RpcAsync: async () => {
        now += 2
        throw Error("private")
      },
    },
    () => now,
  )
  const call = rpc("githubPullRequest", {}, "private")
  expect(rpc.metrics()).toMatchObject({ active: 1, github: 1 })
  await expect(call).rejects.toThrow("private")
  expect(rpc.metrics()).toEqual({ active: 0, github: 0, completed: 1, failed: 1, last: 2 })
  const rows = [{ name: "private", directories: ["private"] }]
  const data = {
    rpc,
    projects: () => rows,
    index: { list: () => rows },
    agents: { running: new Set() },
    git: new Map(),
    prs: new Map(),
  }
  const report = diagnostics(data, { tabs: 49, drafts: 1, unknown: 48, limit: 45 }, true)
  expect(report).not.toContain("private")
  expect(report).toContain("Session tabs: 49 / 45")
})
test("only successful PR reads advance the diagnostics timestamp", async () => {
  let now = 100
  let status = "ok"
  const rpc = loomRpc({ RpcAsync: async () => ({ ok: true, json: { output: { status } } }) }, () => now)
  await rpc("githubPullRequest", {})
  now++
  await rpc("githubRateLimit", {})
  status = "logged-out"
  await rpc("githubPullRequestList", {})
  expect(rpc.lastPrRead()).toBe(100)
})

test("only known cleared, local, idle, unpinned tabs can be evicted, oldest first", () => {
  const tabs = Array.from({ length: 50 }, (_, i) => ({
    id: `t${i}`,
    sessionId: `s${i}`,
    active: i === 0,
    directory: "repo",
    server: "local",
  }))
  const rows = tabs.map(({ sessionId: id }, updated) => ({
    id,
    updated,
    status: "idle",
    serverId: "local",
    directory: "repo",
  }))
  const cleared = new Set(tabs.slice(0, 9).map((t) => t.id))
  const pins = new Set(["s1"])
  const viewed = new Map([["s7", 99]])
  rows[2].busy = true
  rows[3].status = "waiting-question"
  rows[4].status = "waiting-permission"
  rows[5].status = "error"
  rows[6].directory = "elsewhere"
  const pick = () => disposable(tabs, rows, cleared, pins, viewed)
  expect(pick()).toBe(tabs[8])
  cleared.delete("t8")
  expect(pick()).toBe(tabs[7])
  tabs[7].server = "remote"
  expect(pick()).toBeUndefined()
  expect(disposable(tabs.slice(0, 46), rows, new Set(["t9"]), pins, viewed)).toBeUndefined()
  expect(
    decodeStore("viewedAt", { list: [] }, { list: [null, { key: "bad", at: "0" }, { key: "s7", at: 99 }] }),
  ).toEqual({ list: [{ key: "s7", at: 99 }] })
})
