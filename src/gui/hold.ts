import { onCleanup } from "solid-js"

const HOLD_MS = 450
// Holding the primary button runs `onHold`; when it returns true, `swallow` tells the button's click handler to skip
// the click that ends the hold. Keyboard clicks (detail 0) are never swallowed, since a hold whose release missed the
// button leaves the flag set until the next press.
export const createHold = (onHold: () => boolean) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  let held = false
  const cancel = () => {
    clearTimeout(timer)
    timer = undefined
  }
  onCleanup(cancel)
  return {
    handlers: {
      onPointerDown: (event: PointerEvent) => {
        held = false
        cancel()
        if (event.button !== 0) return
        timer = setTimeout(() => {
          timer = undefined
          held = onHold()
        }, HOLD_MS)
      },
      onPointerUp: cancel,
      onPointerLeave: cancel,
      onPointerCancel: cancel,
    },
    swallow: (event: MouseEvent) => {
      const was = held && event.detail > 0
      held = false
      return was
    },
  }
}
