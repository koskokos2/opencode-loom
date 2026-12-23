import { render } from "solid-js/web"

const icons = new Proxy({}, { get: (_, name) => String(name) })

/** The app's controls, as plain elements. */
export const ui = {
  Button: (props) => <button onClick={(event) => props.onClick?.(event)}>{props.children}</button>,
  Icon: (props) => <svg data-icon={props.name} />,
  IconButton: (props) => (
    <button aria-label={props.label} disabled={props.disabled} onClick={(event) => props.onClick?.(event)} />
  ),
  TextInput: (props) => (
    <input value={props.value} aria-label={props.label} onInput={(event) => props.onInput(event.target.value)} />
  ),
  Tooltip: (props) => <span>{props.children}</span>,
}

export const context = (extra) => ({ t: (key) => key, icons, ui, ...extra })

/** Shows a component on an empty page. */
export function show(component) {
  document.body.innerHTML = "<main></main>"
  return render(component, document.querySelector("main"))
}
/** A click by pointer, or by Enter or Space on the focused button, which counts no clicks. */
export function click(element, { keyboard = false } = {}) {
  element.focus()
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true, detail: keyboard ? 0 : 1 }))
}
export const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
