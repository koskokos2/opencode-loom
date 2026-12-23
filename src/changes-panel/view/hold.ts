import type { Accessor } from "solid-js"
import { createEffect } from "solid-js"
import type { ChangesPanelDeps } from "../deps"
import type { LineSelection } from "../line-selection"
import type { createCommentKeeper } from "./comment-keeper"

type HoldDeps = {
  comment: Pick<ReturnType<typeof createCommentKeeper>, "asking" | "writing">
  deps: Pick<ChangesPanelDeps, "hold">
  clearLineSelection: () => void
  commentOpen: Accessor<boolean>
  fileAsk: Accessor<string | undefined>
  lineSelection: Accessor<LineSelection | undefined>
  setFileAsk: (path: undefined) => void
}

/** Tells the host while someone has lines selected or is writing about them. */
export function createHold(input: HoldDeps) {
  const { comment, deps, clearLineSelection, commentOpen, fileAsk, lineSelection, setFileAsk } = input
  const { hold } = deps
  if (!hold) return
  createEffect(() => {
    hold({
      busy: !!lineSelection() || commentOpen() || !!fileAsk(),
      draft: comment.writing() || comment.asking(),
      // What's written stays, and follows its lines into the next diff.
      clear() {
        if (!comment.writing()) clearLineSelection()
        if (!comment.asking()) setFileAsk(undefined)
      },
    })
  })
}
