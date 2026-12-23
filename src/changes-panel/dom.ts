export const prefersReducedMotion = () =>
  typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches

export const caretAt = (x: number, y: number): { node: Node; offset: number } | undefined => {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- each engine has only one of the two
  const position = doc.caretPositionFromPoint?.(x, y)
  if (position) return { node: position.offsetNode, offset: position.offset }
  // Engines without caretPositionFromPoint, such as older WebKit, only have this.
  // oxlint-disable-next-line typescript/no-unnecessary-condition, typescript/no-deprecated -- each engine has only one of the two
  const range = doc.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : undefined
}

/** Whether the person is in another text box or a dialog, which a box that fills in by itself must not take them from. */
export const busyElsewhere = (field: HTMLElement) => {
  const active = field.ownerDocument.activeElement
  if (!active || active === field) return false
  const dialog = active.closest("dialog, [role='dialog'], [role='alertdialog']")
  if (dialog && !dialog.contains(field)) return true
  // Focus inside a frame or a shadow root shows only as its host, where they may well be typing.
  if (active.shadowRoot || active.matches("iframe, webview")) return true
  return active.matches(
    "textarea, input:not([type='checkbox'], [type='radio'], [type='button']), [contenteditable]:not([contenteditable='false'])",
  )
}
