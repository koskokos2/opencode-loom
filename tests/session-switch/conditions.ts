import {
  collapsedMemory,
  diffCache,
  getHighlightCache,
  viewedMemory,
  viewedSeeded,
} from "../../src/changes-panel/caches"

/**
 * What the real app varies around a switch that the other scenarios hold fixed. `setup` runs before the view is
 * picked, `away` while another session is shown, and `back` right after returning.
 */
export type Condition<Session> = {
  setup?: (home: Session) => unknown
  away?: (home: Session) => unknown
  back?: () => Promise<void>
  watchMs?: number
  /** The view legitimately changes for a while after returning; only where it ends up is compared. */
  settles?: boolean
  views?: ("all" | "all-commits" | "pr deep")[]
  aways?: ("same-folder" | "unmount")[]
  /** Fails unless the return loads diffs again, which shows `away` really dropped them. */
  refetches?: boolean
}

/** Leaves the shared caches as they are once other sessions have filled them. */
export const evictDiffs = () => {
  diffCache.clear()
  for (let i = 0; i < 40; i++) getHighlightCache(`evicted ${i}`)
}

/** Forgets viewed marks and collapsed files, as in a window that hasn't shown the pull request yet. */
export const forgetViewed = () => {
  for (const cache of [collapsedMemory, viewedMemory, viewedSeeded]) cache.clear()
}
