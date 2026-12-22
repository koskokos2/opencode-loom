import type { Accessor } from "solid-js"
import { createEffect } from "solid-js"
import type { ChangesPanelDeps } from "../deps"
import type { LineSelection } from "../line-selection"

type HoldDeps = {
  deps: Pick<ChangesPanelDeps, "hold">
  clearLineSelection: () => void
  commentOpen: Accessor<boolean>
  draft: { text: string }
  fileAsk: Accessor<string | undefined>
  fileAskText: Accessor<string>
  lineSelection: Accessor<LineSelection | undefined>
  setFileAsk: (path: undefined) => void
}

/** Tells the host while someone has lines selected or is writing about them. */
export function createHold(input: HoldDeps) {
  const { deps, clearLineSelection, commentOpen, draft, fileAsk, fileAskText, lineSelection, setFileAsk } = input
  const { hold } = deps
  if (!hold) return
  createEffect(() => {
    const asking = !!fileAsk()
    hold({
      busy: !!lineSelection() || commentOpen() || asking,
      draft: (commentOpen() && !!draft.text.trim()) || (asking && !!fileAskText().trim()),
      clear() {
        clearLineSelection()
        setFileAsk(undefined)
      },
    })
  })
}
