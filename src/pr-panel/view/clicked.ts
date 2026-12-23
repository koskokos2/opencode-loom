import { unwrap } from "solid-js/store"

/**
 * A copy of what an action was clicked on. The panel updates its PR in place as it refreshes, and shows another PR when
 * the folder's branch changes, so an action that waits for a dialog or a reply would otherwise move on to that.
 */
export const clicked = <T extends object>(item: T): T => structuredClone(unwrap(item))
