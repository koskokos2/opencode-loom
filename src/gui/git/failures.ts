import { createSignal } from "solid-js"

type Action =
  | "pull"
  | "push"
  | "switch"
  | "review"
  | "merge"
  | "rebase"
  | "stage"
  | "unstage"
  | "discard"
  | "draft"
  | "commit"
  | "restore"
  | "remove"
type Recovery = { title: string; detail: string; reveal: () => void }
type Failure = Recovery & { directory: string; action: Action; runID: string }

// Panels may unmount between an error and recovery. Scope the bounded list to their host window.
function createFailures() {
  const [list, set] = createSignal<Failure[]>([])
  // Embedded pages can lack secure-context APIs such as crypto.randomUUID.
  let version = 0
  function report(directory: string, action: Action, recovery?: Recovery) {
    set((current) => {
      const rest = current.filter((item) => item.directory !== directory || item.action !== action)
      if (!recovery) return rest.length === current.length ? current : rest
      const runID = globalThis.isSecureContext ? crypto.randomUUID() : `${Date.now()}:${++version}`
      return [{ directory, action, ...recovery, runID }, ...rest].slice(0, 10)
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
