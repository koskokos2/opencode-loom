import { createEffect } from "solid-js"
import type { StageState } from "./file-state"

export function Checkbox(props: {
  state: StageState
  label: string
  onToggle: () => void
  disabled?: boolean
  title?: string
  class?: string
}) {
  let input!: HTMLInputElement
  createEffect(() => {
    input.indeterminate = props.state === "partial"
  })
  return (
    <input
      ref={input}
      type="checkbox"
      class={props.class ? `wcp-check ${props.class}` : "wcp-check"}
      aria-label={props.label}
      title={props.title}
      disabled={props.disabled}
      checked={props.state === "all"}
      onClick={(event) => {
        event.stopPropagation()
        event.preventDefault()
        if (props.disabled) return
        props.onToggle()
        // A cancelled click restores the box's previous state after this handler; when onToggle updates the state
        // synchronously, that restore would win, so re-apply it once the click has finished.
        setTimeout(() => {
          input.checked = props.state === "all"
          input.indeterminate = props.state === "partial"
        })
      }}
    />
  )
}
