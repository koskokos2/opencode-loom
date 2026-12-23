import { createMemo, createSignal, untrack } from "solid-js"
import { createPanelReads } from "./panel-reads"
import type { PrsLoad, SprintLoad } from "./refresh-rows"

/** The PR lists' loads in progress; a list is loading while its load is set. */
export function createPrLoads() {
  const [prsLoad, setPrsLoad] = createSignal<PrsLoad>()
  const [sprintLoad, setSprintLoad] = createSignal<SprintLoad>()
  return {
    panelReads: createPanelReads(() => untrack(() => !!prsLoad() || !!sprintLoad())),
    /** Which lists to load once more when the load under way ends, as its answer is out of date already. */
    repeat: new Set<"prs" | "sprint">(),
    prsLoad,
    setPrsLoad,
    prsLoading: createMemo(() => prsLoad() !== undefined),
    sprintLoad,
    setSprintLoad,
    sprintLoading: createMemo(() => sprintLoad() !== undefined),
  }
}
export type PrLoads = ReturnType<typeof createPrLoads>
