import type { DiffLine } from "../diff/parse"
import type { PrCommentPosition } from "../diff/pr-comment-position"
import type { ChangedFile } from "../rpc/git-types"
import type { DiffMode } from "./modes"
import type { GapState, MinimapMark } from "./rows"
import type { LineAnchor, SpotLine } from "./scroll-spot"

export type DiffBodyProps = {
  readOnly?: boolean
  directory: string
  file: ChangedFile
  mode: DiffMode
  range: { from: string; to: string } | undefined
  /** The whole patch, when the panel already has it rather than asking git. */
  patch?: string
  /** Why there's no patch to show, with a page that shows the file instead. */
  noPatch?: { text: string; url?: string }
  root: HTMLElement | undefined
  viewport: () => { top: number; height: number }
  layout: "unified" | "split"
  wrap: boolean
  ignoreWhitespace: boolean
  contextLines: number
  showAllLines: boolean
  selection: () => { anchor: number; focus: number } | undefined
  dragging: () => boolean
  commentOpen: () => boolean
  setCommentOpen: (open: boolean) => void
  canChat: () => boolean
  onStartSelect: (index: number, all: readonly DiffLine[], shift: boolean, fromIndex?: number) => void
  onExtendSelect: (index: number, all: readonly DiffLine[]) => void
  onResetSelect: () => void
  onComment: (text: string) => void
  /** The PR the lines can be commented on, when "all commits" matches its diff on GitHub. */
  prComment: () => { number: number; reason?: string } | undefined
  onPrComment: (text: string, position: PrCommentPosition) => Promise<boolean>
  onExplain: () => void
  onAttach: () => void
  onCopy: () => void
  onApplyPatch: (
    patch: string,
    target: "stage" | "unstage" | "discard",
    toastTitle?: string,
    undoTarget?: "stage" | "unstage",
  ) => void
  /** A git write is running; patch actions wait for it. */
  busy: () => boolean
  onMarks: (marks: MinimapMark[]) => void
  /** Whether the person chose to show this diff although it starts as a summary. */
  forced: boolean
  onForce: () => void
  /** Show an SVG file rendered rather than as a text diff. */
  svgPreview: boolean
  /** The line comment being written; one at a time across the panel, so it survives the section unmounting. */
  draft: { text: string; to: "agent" | "pr" }
  setDraft: (draft: Partial<{ text: string; to: "agent" | "pr" }>) => void
  /** Expanded gaps, kept by the panel while the section is unmounted. */
  savedGaps: { get: () => GapState | undefined; set: (state: GapState) => void }
  /** Measured heights of a long wrapped diff's chunks, kept by the panel while the rows and width stay the same. */
  savedChunks?: () => Map<number, number>
  /**
   * The body height the panel assumes until the diff has rendered. Placeholders take it, so measuring a section that
   * is still loading confirms the estimate instead of shrinking it and pulling many more sections into view.
   */
  estimatedHeight: number
  /** Lets the panel keep a line of this diff at the top of the view (see the panel's anchor). */
  anchor?: {
    set: (anchor: LineAnchor) => void
    unset: (anchor: LineAnchor) => void
    /** This diff's rows moved: rows mounted, chunks measured, or rows added or removed. */
    changed: () => void
    /** Scrolls `line` to `within` pixels below the top of the view and keeps it there. */
    jump: (line: SpotLine, within: number) => void
  }
}
