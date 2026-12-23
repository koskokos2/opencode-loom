import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type JSX } from "solid-js"

type FieldProps = {
  children: JSX.Element
  value: string
  target: string
  enabled?: boolean
  disabled?: boolean
  onBusyChange: (busy: boolean) => void
  kind?: "commit" | "comment"
}

export type PolishField = (props: FieldProps) => JSX.Element

export function createPolishField(options: {
  generate: (text: string, kind: "commit" | "comment", signal: AbortSignal) => Promise<string>
  showButton: () => boolean
  t: (key: string) => string
  notify: (error?: unknown) => void
}): PolishField {
  return (props) => {
    let wrapper!: HTMLDivElement
    let field!: HTMLTextAreaElement
    let pending: AbortController | undefined
    const [busy, setBusy] = createSignal(false)
    const [undo, setUndo] = createSignal<{ original: string; result: string; start: number; end: number }>()
    const available = createMemo(() => props.enabled !== false && !props.disabled)
    const cancel = () => {
      if (!pending) return
      pending.abort()
      pending = undefined
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- cancel can run before the field mounts
      if (field) field.readOnly = false
      setBusy(false)
      props.onBusyChange(false)
    }
    createEffect(
      on([() => props.target, available], () => {
        cancel()
        setUndo(undefined)
      }),
    )
    createEffect(
      on(
        () => props.value,
        (value) => {
          if (undo()?.result !== value) setUndo(undefined)
        },
      ),
    )
    const replace = (start: number, end: number, replacement: string) => {
      if (field.ownerDocument.activeElement === field) {
        field.setSelectionRange(start, end)
        // oxlint-disable-next-line typescript/no-deprecated -- the only edit the field's own undo history records
        if (field.ownerDocument.execCommand("insertText", false, replacement)) return
      }
      field.setRangeText(replacement, start, end, "end")
      field.dispatchEvent(new Event("input", { bubbles: true }))
    }
    const polish = async () => {
      if (!available() || pending || !field.value.trim()) return
      const original = field.value
      const target = props.target
      const { selectionStart, selectionEnd } = field
      const selected = selectionStart !== selectionEnd
      const start = selected ? selectionStart : 0
      const end = selected ? selectionEnd : original.length
      const source = original.slice(start, end)
      if (!source.trim()) return
      field.focus()
      const request = new AbortController()
      pending = request
      field.readOnly = true
      setBusy(true)
      props.onBusyChange(true)
      try {
        const text = await options.generate(source, props.kind ?? "comment", request.signal)
        if (request.signal.aborted || !available() || props.target !== target || field.value !== original) return
        if (text === source) return options.notify()
        field.readOnly = false
        replace(start, end, text)
        setUndo({ original, result: field.value, start: selectionStart, end: selectionEnd })
      } catch (error) {
        if (!request.signal.aborted) options.notify(error)
      } finally {
        if (pending === request) cancel()
      }
    }
    const restore = () => {
      const edit = undo()
      if (!edit || edit.result !== field.value || !available()) return
      replace(0, field.value.length, edit.original)
      field.setSelectionRange(edit.start, edit.end)
      setUndo(undefined)
    }
    onMount(() => {
      const found = wrapper.querySelector("textarea")
      if (!found) return
      field = found
      const keydown = (event: KeyboardEvent) => {
        if (event.isComposing || !available()) return
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "e") {
          event.preventDefault()
          event.stopPropagation()
          void polish()
        } else if (busy() && (event.key === "Escape" || event.key === "Enter")) {
          event.preventDefault()
          event.stopPropagation()
          if (event.key === "Escape") cancel()
        }
      }
      wrapper.addEventListener("keydown", keydown, true)
      onCleanup(() => wrapper.removeEventListener("keydown", keydown, true))
    })
    onCleanup(cancel)
    return (
      <div
        ref={wrapper}
        class="loom-polish-field"
        aria-busy={busy()}
        data-owns-escape={busy() ? "" : undefined}
        onInput={() => setUndo(undefined)}
      >
        {props.children}
        <Show when={available() && props.value.trim() && (options.showButton() || busy() || undo())}>
          <button
            type="button"
            class="loom-polish-action"
            classList={{ "loom-polish-active": busy() || !!undo() }}
            title={options.t(busy() ? "polish.cancel" : undo() ? "polish.undo" : "polish.action")}
            aria-label={options.t(busy() ? "polish.cancel" : undo() ? "polish.undo" : "polish.action")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => (busy() ? cancel() : undo() ? restore() : void polish())}
          >
            {undo() && !busy() ? (
              options.t("polish.undo")
            ) : (
              <>
                <Show when={busy()}>
                  <span class="loom-polish-spinner" />
                </Show>
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  aria-hidden="true"
                >
                  <path d="m3 15 9-9 2 2-9 9z M10 8l2 2 M5 2v4 M3 4h4 M16 11v4 M14 13h4" />
                </svg>
              </>
            )}
          </button>
        </Show>
      </div>
    )
  }
}
