import { expect, mock, test } from "bun:test"
import type { GitResult } from "../../src/rpc/git-types"
import type { MergeAndDiscardDeps } from "../../src/gui/git/merge-discard"
import { hookWarning } from "../../src/gui/git/hook-warning"

// It's JSX, which only Vite can build here.
await mock.module("../../src/gui/git/activity", () => ({ createGitActivity: () => ({}) }))
const { createMergeAndDiscard } = await import("../../src/gui/git/merge-discard")

function setup(result: GitResult) {
  const toasts: { variant: string; title: string }[] = []
  const ctx = {
    t: (key: string) => key,
    toast: { show: (toast: { variant: string; title: string }) => toasts.push(toast) },
  }
  const deps = {
    ctx,
    gitRpc: () => ({ gitDiscardAll: async () => result }),
    stateSnapshot: () => undefined,
    terminalText: (raw: string) => raw,
  }
  const { discardAll } = createMergeAndDiscard(deps as unknown as MergeAndDiscardDeps)
  return { toasts, discardAll }
}
const saved = "Saved working directory and index state On main: Loom discard"

test("a review checkout goes on past nested repositories, which a plain discard still reports", async () => {
  const { discardAll } = setup({ ok: true, output: saved, remaining: ["tool/"] })
  expect(await discardAll("/repo", "Loom's Review PR", true)).toBe(true)
  expect(await discardAll("/repo")).toBe(false)
  const nothing = setup({ ok: true, output: "No local changes to save", remaining: ["tool/"] })
  expect(await nothing.discardAll("/repo", "Loom's Review PR", true)).toBe(true)
  expect(nothing.toasts).toEqual([])
})

test("a review checkout stops when other changes stayed", async () => {
  const { discardAll } = setup({ ok: true, output: saved, remaining: ["tool/", "lib"] })
  expect(await discardAll("/repo", "Loom's Review PR", true)).toBe(false)
})

test("a hook's failure is read from the output of a checkout that worked", () => {
  const warning = "Switched to topic, but its post-checkout hook failed."
  expect(hookWarning(`missing tool\nwarning: ${warning}`)).toBe(warning)
  expect(hookWarning("Switched to branch 'topic'")).toBeUndefined()
})
