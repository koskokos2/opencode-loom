import { createSignal } from "solid-js"

// One per mounted viewer. The write owns its status refresh; a poll or
// the server's change event must not replace the list underneath it.
export function createIndexActivity(translate: (key: string, params?: Record<string, string>) => string) {
  const [label, setLabel] = createSignal("")
  let pending = false
  let timer: number | undefined
  function start(kind: "stage" | "unstage", count?: number) {
    pending = true
    const target = count === undefined ? "selection" : count === 1 ? "file" : "files"
    const show = () => setLabel(translate(`changes.${kind}.${target}`, { count: count?.toLocaleString() ?? "" }))
    // Show bulk operations immediately. A quick checkbox or hunk toggle
    // should not flash the progress indicator for a single frame.
    if (count && count > 1) show()
    else timer = window.setTimeout(show, 120)
  }
  function finish() {
    pending = false
    window.clearTimeout(timer)
    setLabel("")
  }
  return { start, finish, label, pending: () => pending }
}
