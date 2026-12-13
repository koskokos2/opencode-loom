import type { DiffMode as GitDiffMode } from "../rpc/git-types"

/** "turn" shows the files the session's newest agent turn changed, from the agent's own snapshots rather than git. */
export type DiffMode = GitDiffMode | "turn"
export type ImageMode = "side" | "swipe" | "onion"
/** A file the newest agent turn changed, with its whole patch. */
export type TurnFile = { path: string; status: "A" | "D" | "M"; added: number; deleted: number; patch: string }
export type ViewedState = "VIEWED" | "UNVIEWED" | "DISMISSED"
export const MODES = ["unstaged", "staged", "all"] as const
export type WorkMode = (typeof MODES)[number]
/** The mode that lists every changed file with the least else: staged when nothing is unstaged, all when mixed. */
export const workingMode = (total: number, unstaged: number): WorkMode =>
  unstaged === total ? "unstaged" : unstaged === 0 ? "staged" : "all"
/** A commit view: `"all"` for every branch commit together, or one commit by id. */
export type CommitView = string
export const MODE_ICONS = { unstaged: "file-document", staged: "checklist", all: "sessions-stack" } as const
export type ImageSideKey = "old" | "new"
export const IMAGE_SIDES: readonly ImageSideKey[] = ["old", "new"]
export const IMAGE_MODES = [
  { mode: "side", label: "changes.imageSide" },
  { mode: "swipe", label: "changes.imageSwipe" },
  { mode: "onion", label: "changes.imageOnion" },
] as const

export type CommitPlace = "list" | "dock"
