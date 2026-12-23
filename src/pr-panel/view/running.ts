import { createEffect, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { prKey } from "../../pr-queue"
import type { Details } from "../types"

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

/** What is under way on the PR the panel shows. */
export function createRunning(pr: () => Details | undefined, load: () => Promise<void>) {
  const on = (action: Action) => () => {
    const shown = pr()
    return !!shown && isRunning(shown, action)
  }
  // An action that was already under way when its PR came into view reloads the panel it was pressed in, which may be
  // gone, so this one reads the result itself.
  let key = ""
  let joined = false
  createEffect(() => {
    const shown = pr()
    const busy = !!shown && ACTIONS.some((action) => isRunning(shown, action))
    const next = shown ? prKey(shown) : ""
    if (next !== key) {
      key = next
      joined = busy
    } else if (joined && !busy) {
      joined = false
      untrack(() => void load())
    }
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
