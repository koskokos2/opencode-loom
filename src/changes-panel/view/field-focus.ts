import { onCleanup } from "solid-js"

/**
 * Gives a text box focus when the person opens it, and back again with its cursor when it's drawn anew under them. A box
 * that comes back while they type somewhere else leaves them there.
 */
export function createFieldFocus() {
  let wanted = false
  let left: { start: number; end: number } | undefined
  return {
    want: () => void (wanted = true),
    ref(field: HTMLTextAreaElement) {
      const opened = wanted
      const cursor = left
      wanted = false
      left = undefined
      // One change can draw the box several times over before it gets its focus.
      let settled = !opened && !cursor
      onCleanup(() => {
        if (!settled) {
          wanted = opened
          left = cursor
          return
        }
        left = document.activeElement === field ? { start: field.selectionStart, end: field.selectionEnd } : undefined
      })
      if (settled) return
      queueMicrotask(() => {
        settled = true
        if (!field.isConnected) return
        if (opened) return field.focus()
        const active = document.activeElement
        if (!cursor || active?.matches("input, textarea, [contenteditable]")) return
        field.focus({ preventScroll: true })
        field.setSelectionRange(cursor.start, cursor.end)
      })
    },
  }
}
