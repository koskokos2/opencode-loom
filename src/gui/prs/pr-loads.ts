import { createMemo, createSignal } from "solid-js"
import type { PrsLoad, SprintLoad } from "./refresh-rows"

/** The PR lists' loads in progress; a list is loading while its load is set. */
export function createPrLoads() {
  const [prsLoad, setPrsLoad] = createSignal<PrsLoad>()
  const [sprintLoad, setSprintLoad] = createSignal<SprintLoad>()
  return {
    prsLoad,
    setPrsLoad,
    prsLoading: createMemo(() => prsLoad() !== undefined),
    sprintLoad,
    setSprintLoad,
    sprintLoading: createMemo(() => sprintLoad() !== undefined),
  }
}
export type PrLoads = ReturnType<typeof createPrLoads>
