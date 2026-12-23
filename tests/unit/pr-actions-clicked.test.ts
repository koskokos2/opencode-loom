import { beforeEach, expect, test } from "bun:test"
import type { Context, Ui } from "@opencode/plugin/gui"
import { UNCONFIRMED } from "../../src/github/unconfirmed"
import type { PrPanelDeps } from "../../src/pr-panel/deps"
import { markDiff, readRevision } from "../../src/pr-panel/revisions"
import type { Details } from "../../src/pr-panel/types"
import { createBranchActions } from "../../src/pr-panel/view/branch-actions"
import { createFailure } from "../../src/pr-panel/view/failure"
import { MERGE_CHANGED } from "../../src/pr-panel/view/merge-check"
import { createReview } from "../../src/pr-panel/view/review"
import { createThreadActions } from "../../src/pr-panel/view/thread-actions"
import type { ReviewThread } from "../../src/rpc/github-types"
import { findNode, type Node } from "../support/plain-jsx"

const { createMerge } = await import("../../src/pr-panel/view/merge")
const { createPrState } = await import("../../src/pr-panel/view/pr-state")
const { createRequestChanges } = await import("../../src/pr-panel/view/request-changes")

let count = 0
const sha = (digit: string) => digit.repeat(40)
const details = (head = "a", number = ++count) =>
  ({
    id: `PR_clicked_${number}`,
    repo: "example/clicked",
    number,
    title: `Change ${number}`,
    url: "",
    headSha: sha(head),
    branch: `topic-${number}`,
    base: "main",
    state: "OPEN",
    viewer: "me",
    viewerReview: "",
    mergeState: "CLEAN",
    merge: { canMerge: true, methods: ["squash"], defaultMethod: "squash", deleteBranch: false },
    checkItems: [
      { name: "unit", status: "fail", runId: 11, jobId: 1 },
      { name: "lint", status: "fail", runId: 12, jobId: 2 },
    ],
    threads: [],
  }) as unknown as Details

type Call = Record<string, unknown>
type Toast = { title: string; description?: string; actions?: { label: string; run: () => void }[] }
type Handler = (event?: unknown) => unknown
let sent: [string, Call][] = []
let toasts: Toast[] = []
let shown: Node | undefined
let closed = 0
let loads = 0
let github: Details
let reply: Call
let whileConfirming = () => {}
beforeEach(() => {
  sent = []
  toasts = []
  shown = undefined
  closed = loads = 0
  reply = { ok: true, output: "" }
  whileConfirming = () => {}
})

const ctx = {
  t: (key: string, vars?: Record<string, string>) => [key, ...Object.values(vars ?? {})].join(" "),
  plural: (key: string) => key,
  toast: { show: (toast: Toast) => void toasts.push(toast) },
  sessions: { current: () => ({ id: "one" }) },
  dialogs: {
    confirm: async () => (whileConfirming(), true),
    open: (render: (handle: { close: () => void }) => Node) => void (shown = render({ close: () => void closed++ })),
  },
} as unknown as Context
const ui = { Dialog: "Dialog", Button: "Button", Icon: "Icon" } as unknown as Ui
const rpc = new Proxy(
  {},
  {
    get: (_, method: string) => async (input: Call) => {
      if (method === "githubPullRequestSummary") return { pr: github }
      sent.push([method, input])
      return reply
    },
  },
)
const deps = {
  rpc: () => rpc,
  snapshot: () => undefined,
  mergeMethodOf: () => undefined,
  setMergeMethod: () => {},
  PolishField: "PolishField",
} as unknown as PrPanelDeps
const common = {
  ctx,
  deps,
  failure: createFailure({ ctx, deps, props: { sessionID: "one", directory: "/one" } }),
  load: async () => void loads++,
  prName: (pr: Details) => `${pr.repo}#${pr.number}`,
  ui,
  SubmitKeys: () => null,
}
const no = () => false
const nothing = () => undefined

const press = async (match: (node: Node) => boolean, handler = "onClick", event?: unknown) => {
  const node = findNode(shown, match)
  if (!node) throw new Error("Not in the dialog")
  await (node.props[handler] as Handler)(event)
  await Bun.sleep(0)
}
const submit = (node: Node) => node.props.variant === "submit"
const textarea = (node: Node) => node.type === "textarea"
/** What a refresh or another PR in the panel does to the PR its actions were given. */
const becomes = (live: Details, next: Details) => void Object.assign(live, next)

test("Merge stops when commits arrive while its dialog is open", async () => {
  const live = details()
  createMerge(common).mergePr(live)
  github = details("b", live.number)
  becomes(live, github)
  await press((node) => node.props.class === "wpr-merge-main")
  expect(sent).toEqual([])
  expect(toasts.at(-1)?.description).toBe(MERGE_CHANGED)
  expect([closed, loads]).toEqual([1, 1])
})

test("Merge and Close act on the PR they were opened for after the panel moves to another", async () => {
  const first = details()
  const live = structuredClone(first)
  github = first
  createMerge(common).mergePr(live)
  becomes(live, details("c"))
  await press((node) => node.props.class === "wpr-merge-main")
  expect(sent.at(-1)).toMatchObject(["githubMergePullRequest", { number: first.number, sha: first.headSha }])

  const second = structuredClone(first)
  createPrState({
    ...common,
    changingState: no,
    markingReady: no,
    setChangingState: nothing,
    setMarkingReady: nothing,
  }).closePr(second)
  becomes(second, details("c"))
  await press(submit)
  expect(sent.at(-1)).toMatchObject(["githubSetPullRequestState", { number: first.number, state: "closed" }])
})

test("Mark ready keeps its PR while it asks", async () => {
  const live = details()
  const { id } = live
  whileConfirming = () => becomes(live, details("c"))
  const { markReady } = createPrState({
    ...common,
    changingState: no,
    markingReady: no,
    setChangingState: nothing,
    setMarkingReady: nothing,
  })
  await markReady(live)
  expect(sent).toEqual([["githubMarkReady", { prId: id }]])
})

const reviewing = () =>
  createReview({
    ...common,
    approving: no,
    convoBody: () => "",
    polishingConvo: no,
    postingConvo: no,
    setApproving: nothing,
    setComposingConvo: nothing,
    setConvoBody: nothing,
    setPostingConvo: nothing,
  })
const requesting = () => createRequestChanges({ ...common, requestingChanges: no, setRequestingChanges: nothing })
const anyway = () =>
  toasts
    .at(-1)
    ?.actions?.find((action) => action.label === "pr.reviewAnyway")
    ?.run()
/** A PR whose diff up to `b` couldn't be loaded. */
const unreadable = () => {
  const live = details()
  readRevision(live)
  live.headSha = sha("b")
  markDiff(live, "failed")
  return live
}

test("Review anyway reviews the commit it named, not one that arrived since", async () => {
  const approved = unreadable()
  await reviewing().approve(approved)
  approved.headSha = sha("c")
  anyway()
  await Bun.sleep(0)
  expect(sent).toMatchObject([["githubApprovePullRequest", { sha: sha("b") }]])

  const changes = unreadable()
  requesting()(changes)
  changes.headSha = sha("c")
  anyway()
  await press(textarea, "onInput", { currentTarget: { value: "Split this" } })
  await press(submit)
  expect(sent.at(-1)).toMatchObject(["githubRequestChanges", { sha: sha("b"), body: "Split this" }])
})

test("a Request changes summary is offered again after a failed send, however the dialog was closed", async () => {
  const pr = details()
  readRevision(pr)
  const open = () => {
    requesting()(pr)
    return findNode(shown, textarea)?.props.value
  }
  const type = (value: string) => press(textarea, "onInput", { currentTarget: { value } })
  const cancel = () => press((node) => node.props.variant === "ghost")
  expect(open()).toBe("")
  await type("My summary")
  reply = { ok: false, output: UNCONFIRMED }
  await press(submit)
  expect(toasts.at(-1)?.title).toBe("pr.unconfirmed")
  // Escape closes it without telling the panel.
  expect(open()).toBe("My summary")
  await press(submit)
  await cancel()
  expect(open()).toBe("My summary")
  reply = { ok: true, output: "" }
  await press(submit)
  expect(open()).toBe("")
  await type("Never sent")
  await cancel()
  expect(open()).toBe("")
})

const branchActions = (watched: unknown[][]) =>
  createBranchActions({
    ...common,
    rerunnableRuns: () => [11, 12],
    rerunning: () => undefined,
    setQuietUpdateOpen: nothing,
    setRerunning: nothing,
    setUpdateMenuOpen: nothing,
    setUpdatingBranch: nothing,
    updateMethod: () => "merge",
    updatingBranch: no,
    watchRerun: async (pr, what, runs) => void watched.push([pr.number, what, runs]),
  })

test("a re-run GitHub only partly started says so and follows the runs that did", async () => {
  const watched: unknown[][] = []
  const live = details()
  const { number } = live
  whileConfirming = () => becomes(live, details("c"))
  reply = { ok: true, output: "Re-run started for 1 of 2 workflow runs.", refused: [11] }
  await branchActions(watched).rerun(live, "all")
  expect(toasts).toMatchObject([{ title: "pr.rerunStarted", description: reply.output }])
  expect(watched).toEqual([[number, "all", [12]]])
})

test("a resolved thread shows what was asked for, even when a refresh got there first", async () => {
  const thread = { id: "T", path: "a.ts", line: 1, resolved: false, comments: [] } as unknown as ReviewThread
  const marks: unknown[] = []
  const pr = details()
  const { toggleResolve } = createThreadActions({
    ...common,
    busyThreads: {},
    markThreadsSeen: nothing,
    polishingReply: no,
    pr: () => pr,
    replyBody: () => "",
    replyingId: () => undefined,
    setBusyThreads: nothing,
    setPrStore: (...path: unknown[]) => marks.push(path.at(-1)),
    setReplyBody: nothing,
    setReplyingId: nothing,
  })
  const done = toggleResolve(thread)
  Object.assign(thread, { resolved: true })
  await done
  expect(marks).toEqual([true])
})

test("a thread resolved after the panel moved to a PR that hasn't loaded isn't called unconfirmed", async () => {
  const { createStore } = await import("solid-js/store")
  const thread = {
    id: "T",
    path: "a.ts",
    line: 1,
    resolved: false,
    replyTo: 3,
    comments: [],
  } as unknown as ReviewThread
  const [store, setStore] = createStore<{ data?: Details }>({})
  const actions = createThreadActions({
    ...common,
    deps: {
      ...deps,
      rpc: () => ({
        githubReplyThread: async () => reply,
        githubResolveThread: async () => (setStore("data", undefined), reply),
      }),
    } as unknown as PrPanelDeps,
    busyThreads: {},
    markThreadsSeen: nothing,
    polishingReply: no,
    pr: () => store.data,
    replyBody: () => "Done",
    replyingId: () => undefined,
    setBusyThreads: nothing,
    setPrStore: setStore,
    setReplyBody: nothing,
    setReplyingId: nothing,
  })
  setStore("data", { ...details(), threads: [thread] })
  await actions.toggleResolve(thread)
  setStore("data", { ...details(), threads: [thread] })
  await actions.submitReply(details(), thread, true)
  expect(toasts).toEqual([])
})
