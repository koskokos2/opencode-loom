/** Whether focus left the element `event` is handled on for somewhere outside it, as when a menu should close. */
export const focusLeft = (event: FocusEvent & { currentTarget: Element }) =>
  !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
