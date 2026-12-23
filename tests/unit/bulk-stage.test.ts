import { beforeEach, expect, test } from "bun:test"
import { bulkStageState } from "../../src/changes-panel/bulk-stage"
import { createFileActions } from "../../src/changes-panel/view/actions"
import type { ChangedFile } from "../../src/rpc/git-types"

const file = (path: string, change: Partial<ChangedFile> = { unstaged: "M" }): ChangedFile => ({
  path,
  stagedAdded: 0,
  stagedDeleted: 0,
  unstagedAdded: 0,
  unstagedDeleted: 0,
  binary: false,
  ...change,
})
const nested = file(".worktrees/review/", { unstaged: "?" })
const edited = file("a.ts")
const added = file("new.ts", { unstaged: "?" })
const staged = file("b.ts", { staged: "M" })

let staging: string[][] = []
let unstaging: string[][] = []
let toasts: { title: string; description?: string }[] = []
beforeEach(() => {
  staging = []
  unstaging = []
  toasts = []
})

const write = (log: () => string[][]) => async (input: { paths: string[] }) => {
  log().push(input.paths)
  return { ok: true, output: "" }
}
const { toggle } = createFileActions({
  busy: () => false,
  committing: () => false,
  ctx: {
    t: (key: string, values?: { paths?: string }) => `${key} ${values?.paths ?? ""}`,
    plural: (key: string, count: number) => `${key} ${count}`,
    toast: { show: (toast: { title: string }) => void toasts.push(toast) },
  },
  deps: { rpc: () => ({ gitStage: write(() => staging), gitUnstage: write(() => unstaging) }) },
  failureStart: () => ({ directory: "/repo", at: 0, state: undefined }),
  showFailure: () => {},
  load: async () => {},
  props: { sessionID: "s", directory: "/repo" },
  readOnly: () => false,
  setBusy: () => {},
  workMode: () => "all",
} as unknown as Parameters<typeof createFileActions>[0])
const run = (files: ChangedFile[], bulk: boolean) =>
  new Promise<boolean>((done) => toggle(files, bulk ? { bulk, done } : { done }))

test("staging a whole list leaves nested repositories out and names them", async () => {
  expect(await run([edited, nested, added], true)).toBe(true)
  expect(staging).toEqual([["a.ts", "new.ts"]])
  expect(toasts).toEqual([
    { title: "changes.stage.nested 1", description: "changes.stage.nestedHint .worktrees/review/" },
  ])
})

test("a list with only a nested repository stages nothing and says why", async () => {
  expect(await run([nested], true)).toBe(false)
  expect(staging).toEqual([])
  expect(toasts).toHaveLength(1)
})

test("a nested repository's own checkbox stages it", async () => {
  expect(await run([nested], false)).toBe(true)
  expect(staging).toEqual([[".worktrees/review/"]])
  expect(toasts).toEqual([])
})

test("a list whose other files are all staged reads as staged, and unstages without a notice", async () => {
  expect(bulkStageState([staged, nested])).toBe("all")
  expect(await run([staged, nested], true)).toBe(true)
  expect(unstaging).toEqual([["b.ts"]])
  expect(toasts).toEqual([])
  expect(bulkStageState([nested])).toBe("none")
  expect(bulkStageState([staged, edited, nested])).toBe("partial")
})
