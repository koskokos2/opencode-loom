import { isRasterImagePath } from "../image-types"
import type { ChangedFile } from "../rpc/git-types"
import { isGeneratedPath, LOCKFILES } from "./file-badges"
import { basename } from "./file-tree"
import { LARGE_DIFF_LINES, LARGE_GENERATED_LINES } from "./layout"
import type { DiffMode } from "./modes"

export type StageState = "none" | "partial" | "all"
export const stageStateOf = (files: readonly ChangedFile[]): StageState => {
  if (files.length === 0) return "none"
  const staged = files.filter((file) => file.staged && !file.unstaged).length
  const touched = files.filter((file) => file.staged).length
  if (staged === files.length) return "all"
  return touched > 0 ? "partial" : "none"
}

// Files in a commit range or an agent turn carry their change in the staged fields, so those modes read like "staged".
const stagedLike = (mode: DiffMode) => mode === "staged" || mode === "range" || mode === "turn"
export const inMode = (file: ChangedFile, mode: DiffMode) =>
  mode === "unstaged" ? !!file.unstaged : stagedLike(mode) ? !!file.staged : true

export const countsIn = (file: ChangedFile, mode: DiffMode) =>
  mode === "unstaged"
    ? { added: file.unstagedAdded, deleted: file.unstagedDeleted }
    : stagedLike(mode)
      ? { added: file.stagedAdded, deleted: file.stagedDeleted }
      : { added: file.stagedAdded + file.unstagedAdded, deleted: file.stagedDeleted + file.unstagedDeleted }

export const statusOf = (file: ChangedFile, mode: DiffMode) => {
  const letter = stagedLike(mode) ? file.staged : mode === "unstaged" ? file.unstaged : (file.unstaged ?? file.staged)
  return letter === "?" ? "A" : (letter ?? "M")
}

// Deleted files and lockfiles rarely need line-by-line review, so they start as a one-line summary. Deleted binary
// files and images skip it: their body is already one line or one image.
export const minimizedOf = (file: ChangedFile, mode: DiffMode): "deleted" | "lockfile" | undefined => {
  if (statusOf(file, mode) === "D") return file.binary || isRasterImagePath(file.path) ? undefined : "deleted"
  if (LOCKFILES.has(basename(file.path).toLowerCase())) return "lockfile"
  return undefined
}

export const isLargeDiff = (file: ChangedFile, mode: DiffMode) => {
  const { added, deleted } = countsIn(file, mode)
  const total = added + deleted
  return total > LARGE_DIFF_LINES || (isGeneratedPath(file.path) && total > LARGE_GENERATED_LINES)
}
