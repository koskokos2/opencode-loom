import { beforeEach, expect, onTestFinished, test } from "bun:test"
import { createRoot } from "solid-js"
import type { ChangesPanelDeps } from "../../src/changes-panel/deps"
import { createFileActions } from "../../src/changes-panel/view/actions"
import { createExplainAndPatch } from "../../src/changes-panel/view/explain"
import { createLoading } from "../../src/changes-panel/view/loading"
import type { ChangedFile } from "../../src/rpc/git-types"

// A panel that stays mounted follows the window to another session, and its folder, without being drawn anew.
type TurnFile = Awaited<ReturnType<NonNullable<ChangesPanelDeps["lastTurn"]>["load"]>>[number]
const file = { path: "a.ts", unstaged: "M" } as ChangedFile
const ok = { ok: true, output: "" }
let props = { sessionID: "one", directory: "/one" }
let mode = "unstaged"
let calls: unknown[][] = []
let cleared: string[] = []
let undo: (() => void) | undefined
/** What happens while the dialog is open or the diff is read again. */
let meanwhile = () => {}
const move = () => {
  Object.assign(props, { sessionID: "two", directory: "/two" })
  mode = "staged"
}
beforeEach(() => {
  props = { sessionID: "one", directory: "/one" }
  mode = "unstaged"
  calls = []
  cleared = []
  undo = undefined
  meanwhile = () => {}
})

const write = (name: string) => async (input: { directory: string }) => {
  calls.push([name, input.directory])
  return ok
}
const shared = () => ({
  busy: () => false,
  committing: () => false,
  ctx: {
    t: (key: string) => key,
    toast: { show: (toast: { action?: { onClick: () => void } }) => void (undo = toast.action?.onClick) },
    dialogs: {
      confirm: async () => {
        meanwhile()
        return true
      },
    },
  },
  deps: {
    rpc: () => ({
      gitRevert: write("revert"),
      gitApplyPatch: write("apply"),
      gitFileDiff: async (input: { directory: string; mode: string }) => {
        calls.push(["read", input.directory, input.mode])
        meanwhile()
        return { patch: "shown" }
      },
    }),
  },
  failureStart: (directory?: string) => ({ directory: directory ?? props.directory, at: 0, state: undefined }),
  showFailure: () => {},
  load: async () => {},
  props,
  readOnly: () => false,
  setBusy: () => {},
  workMode: () => mode,
})
const patching = () =>
  createExplainAndPatch({
    ...shared(),
    mutating: () => false,
    clearLineSelection: (path: string) => void cleared.push(path),
    commentKeeper: { writing: () => false },
  } as unknown as Parameters<typeof createExplainAndPatch>[0]).applyPartialPatch

test("discarding a file goes to the folder it was confirmed in", async () => {
  meanwhile = move
  const { revert } = createFileActions(shared() as unknown as Parameters<typeof createFileActions>[0])
  await revert([file])
  expect(calls).toEqual([["revert", "/one"]])
})

for (const target of ["stage", "unstage", "discard"] as const)
  test(`${target} of part of a diff stays in its folder while the diff is checked`, async () => {
    meanwhile = move
    await patching()(file, "patch", target, "shown", "title")
    expect(calls.at(-1)).toEqual(["apply", "/one"])
    // The dialog comes first, so the check still reads the view the lines were picked in.
    expect(calls[0]).toEqual(["read", "/one", "unstaged"])
    expect(cleared).toEqual([])
  })

test("a partial stage that stays put clears its selection, and its Undo keeps its folder after a move", async () => {
  await patching()(file, "patch", "stage", "shown", "title", "unstage")
  expect(cleared).toEqual(["a.ts"])
  move()
  undo?.()
  await Bun.sleep(0)
  expect(calls.at(-1)).toEqual(["apply", "/one"])
})

test("Last agent turn never shows another session's files, also when the next one can't be read", async () => {
  const turn: TurnFile[] = [{ path: "one.ts", status: "M", added: 1, deleted: 0, patch: "" }]
  let next = Promise.withResolvers<TurnFile[]>()
  const errors: unknown[] = []
  const none = () => undefined
  const input = {
    ...Object.fromEntries(
      ["changes", "commits", "commitView", "gapStates", "lastWorking", "preview", "range", "rangeError"].map((name) => [
        name,
        none,
      ]),
    ),
    ...{ rangeKey: none, rangeView: none, read: none, remote: none, visible: () => false, bumpFiles: none },
    rangeFiles: {},
    chunkMemory: new Map(),
    minimapMarks: new Map(),
    deps: { rpc: none, lastTurn: { load: () => next.promise, watch: () => none } },
    props,
    setError: (error: unknown) => void errors.push(error),
    turnView: () => true,
  } as unknown as Parameters<typeof createLoading>[0]
  const { loading, dispose } = createRoot((end) => ({ loading: createLoading(input), dispose: end }))
  onTestFinished(dispose)
  next.resolve(turn)
  await loading.loadTurn()
  expect(loading.turnFiles).toMatchObject({ loaded: true, files: [{ path: "one.ts" }] })

  props.sessionID = "two"
  next = Promise.withResolvers()
  const reading = loading.loadTurn()
  expect(loading.turnFiles).toMatchObject({ loaded: false, files: [] })
  next.reject(new Error("Offline"))
  await reading
  expect(loading.turnFiles.loaded).toBe(false)
  expect(errors.at(-1)).toBe("Offline")
})
