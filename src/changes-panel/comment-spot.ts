import { prCommentPosition, type PrCommentPosition } from "../diff/pr-comment-position"
import type { LineSelection } from "./line-selection"

/** The lines a comment is on, by which two with the same text in one file are told apart. */
export const spotKey = ({ line, side, startLine = line, startSide = side }: PrCommentPosition) =>
  `${startSide}${startLine}-${side}${line}`

/** As GitHub counts the lines for a PR comment. A question can be about lines GitHub doesn't take. */
export function spotOf({ anchor, focus, lines }: LineSelection, to: "agent" | "pr"): PrCommentPosition | undefined {
  const [from, end] = [Math.min(anchor, focus), Math.max(anchor, focus)]
  if (to === "pr") return prCommentPosition(lines, from, end)
  const place = (index: number) => {
    const line = lines.at(index)
    return {
      line: (line?.kind === "del" ? line.old : line?.new) ?? 0,
      side: line?.kind === "del" ? "LEFT" : "RIGHT",
    } as const
  }
  const [first, last] = [place(from), place(end)]
  return { ...last, startLine: first.line, startSide: first.side }
}
