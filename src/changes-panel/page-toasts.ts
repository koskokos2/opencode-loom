import { createSignal } from "solid-js"

type ToastSpec = {
  title: string
  description?: string
  variant?: string
  action?: { label: string; onClick: () => void }
  actions?: { label: string; run: () => void }[]
}

/**
 * Toasts show natively, as Desktop 2.5's did, and their buttons run back in the page. Without the native host the
 * title shows in the page's own status line for a moment.
 */
export function pageToasts(send: (message: unknown) => boolean) {
  const [feedback, setFeedback] = createSignal("")
  let timer: number | undefined
  const runs = new Map<string, (() => void)[]>()
  let seq = 0
  /** `draft` is the commit message its button uses, which the host keeps for when this page is gone. */
  function show(spec: ToastSpec, draft?: string) {
    const buttons = [
      ...(spec.actions ?? []),
      ...(spec.action ? [{ label: spec.action.label, run: spec.action.onClick }] : []),
    ]
    const id = String(++seq)
    if (buttons.length)
      runs.set(
        id,
        buttons.map(({ run }) => run),
      )
    if (runs.size > 20) runs.delete(runs.keys().next().value ?? "")
    const sent = send({
      kind: "toast",
      id,
      title: spec.title,
      description: spec.description?.slice(0, 2000),
      error: spec.variant === "error",
      actions: buttons.map(({ label }) => label),
      draft,
    })
    if (sent) return
    setFeedback(spec.description ? `${spec.title} · ${spec.description.slice(0, 240)}` : spec.title)
    window.clearTimeout(timer)
    timer = window.setTimeout(() => setFeedback(""), 1800)
  }
  return {
    show,
    feedback,
    run(id: string, index: number) {
      runs.get(id)?.[index]?.()
      runs.delete(id)
    },
    dispose() {
      window.clearTimeout(timer)
    },
  }
}
