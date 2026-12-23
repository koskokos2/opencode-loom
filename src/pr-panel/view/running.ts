import { createEffect, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { prKey } from "../../pr-queue"
import type { Details, PrTarget } from "../types"

const ACTIONS = ["approve", "requestChanges", "merge", "markReady", "state", "updateBranch", "rerun"] as const
type Action = (typeof ACTIONS)[number]
type Target = { repo: string; number: number }
/** What is being re-run: "failed", "all", or one job's ID. */
export type Rerun = "failed" | "all" | number

// Shared by every PR panel in the window, since an action outlasts the panel it was pressed in.
const [running, setRunning] = createStore<Partial<Record<string, Rerun | true>>>({})
const keyOf = (pr: Target, action: Action) => `${prKey(pr)}\n${action}`

export const isRunning = (pr: Target, action: Action) => running[keyOf(pr, action)] !== undefined
/** `on` is what is being re-run, or whether any other action is under way. */
export const markRunning = (pr: Target, action: Action, on: Rerun | boolean) =>
  setRunning(keyOf(pr, action), on === false ? undefined : on)

/** Comments, replies, edits and other writes on their way to GitHub, by PR. */
const [writes, setWrites] = createStore<Partial<Record<string, number>>>({})
/** Counts a write to the PR as under way until the returned function is called. */
export const startWrite = (pr: Target) => {
  const key = prKey(pr)
  setWrites(key, (count = 0) => count + 1)
  return () => setWrites(key, (count = 1) => count - 1 || undefined)
}
const isBusy = (pr: Target | undefined) =>
  !!pr && (!!writes[prKey(pr)] || ACTIONS.some((action) => isRunning(pr, action)))

/** What is under way on the PR the panel shows. `target` is known before the PR has loaded. */
export function createRunning(
  pr: () => Details | undefined,
  load: () => Promise<void>,
  target: () => PrTarget | undefined,
) {
  const on = (action: Action) => () => {
    const shown = pr()
    return !!shown && isRunning(shown, action)
  }
  // A write that was already under way when its PR came into view reloads the panel it was pressed in, which may be
  // gone, so this one reads the result itself.
  let place = ""
  let name = ""
  let joined = false
  createEffect(() => {
    const at = target()
    const shown = pr()
    const busy = isBusy(at) || isBusy(shown)
    const nextPlace = at ? prKey(at) : ""
    // A renamed repository's PR has another name than the link it was opened by, known once it has loaded.
    const nextName = shown ? prKey(shown) : ""
    if (nextPlace !== place) joined = busy
    else if (nextName !== name) joined ||= busy
    place = nextPlace
    name = nextName
    if (!joined || busy) return
    joined = false
    untrack(() => void load())
  })
  return {
    approving: on("approve"),
    changingState: on("state"),
    markingReady: on("markReady"),
    merging: on("merge"),
    requestingChanges: on("requestChanges"),
    rerunning: (): Rerun | undefined => {
      const shown = pr()
      const what = shown && running[keyOf(shown, "rerun")]
      return what === true ? undefined : what
    },
    updatingBranch: on("updateBranch"),
  }
}
