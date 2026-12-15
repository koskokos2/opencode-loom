import { createSignal } from "solid-js"
import type { GitAction } from "../pr-types"

type Action = GitAction | "stage" | "unstage" | "discard" | "draft" | "commit" | "restore" | "remove"
type Recovery = { title: string; detail: string; reveal: () => void }
type Failure = Recovery & { directory: string; action: Action; runID: string }

// Panels may unmount between an error and recovery. Scope the bounded list to their host window.
function createFailures() {
  const [list, set] = createSignal<Failure[]>([])
  function report(directory: string, action: Action, recovery?: Recovery) {
    set((current) => {
      const rest = current.filter((item) => item.directory !== directory || item.action !== action)
      if (!recovery) return rest.length === current.length ? current : rest
      return [{ directory, action, ...recovery, runID: crypto.randomUUID() }, ...rest].slice(0, 10)
    })
  }
  return { list, report }
}
const windows = new WeakMap<object, ReturnType<typeof createFailures>>()
export function failures(ctx: object) {
  let state = windows.get(ctx)
  if (!state) {
    state = createFailures()
    windows.set(ctx, state)
  }
  return state
}
