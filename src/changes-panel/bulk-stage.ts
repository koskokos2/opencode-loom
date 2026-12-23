import type { Context } from "@opencode/plugin/gui"
import type { ChangedFile } from "../rpc/git-types"
import { stageStateOf } from "./file-state"

const NAMED = 3

/** A repository or worktree inside this checkout that isn't part of it. Git lists it as one folder. */
const isNestedRepo = (file: ChangedFile) => file.unstaged === "?" && file.path.endsWith("/")

/** How much of what a folder's or the list's own checkbox acts on is staged. */
export const bulkStageState = (files: readonly ChangedFile[]) => {
  const own = files.filter((file) => !isNestedRepo(file))
  return stageStateOf(own.length > 0 ? own : files)
}

/**
 * `files` without nested repositories, telling the user about any left out. Git commits one as a link to a commit,
 * without its files, and other clones can't follow that link, so only staging it by itself adds it.
 */
export function leaveOutNested(ctx: Pick<Context, "plural" | "t" | "toast">, files: readonly ChangedFile[]) {
  const nested = files.filter(isNestedRepo).map((file) => file.path)
  if (nested.length === 0) return files
  const rest = files.filter((file) => !isNestedRepo(file))
  // Then the click unstages.
  if (stageStateOf(rest) === "all") return rest
  const more = nested.length > NAMED ? [`+${nested.length - NAMED}`] : []
  ctx.toast.show({
    title: ctx.plural("changes.stage.nested", nested.length),
    description: ctx.t("changes.stage.nestedHint", { paths: [...nested.slice(0, NAMED), ...more].join(", ") }),
  })
  return rest
}
