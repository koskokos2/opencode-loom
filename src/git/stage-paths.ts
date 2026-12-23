import { lstat } from "node:fs/promises"
import { join } from "node:path"
import type { GitResult } from "../rpc/git-types"
import { gitStdin, nameSome } from "./git-command"

const CONCURRENCY = 200
const bare = (path: string) => path.replace(/\/$/, "")

/** Whether `paths` has a folder above `path`. */
const isBelow = (paths: ReadonlySet<string>, path: string) => {
  for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1))
    if (paths.has(path.slice(0, end))) return true
  return false
}

/** `paths` without those below another one, which git can report as unknown when a folder took a file's place. */
export const outermost = (paths: string[]) => {
  const all = new Set(paths)
  return paths.filter((path) => !isBelow(all, path))
}

/** Those of `paths` that are one of `files` or a folder holding any. */
export const withPathsIn = (paths: string[], files: string[]) => {
  const wanted = new Set(paths.map(bare))
  const found = new Set<string>()
  for (const file of files.map(bare))
    for (let end = file.length; end > 0; end = file.lastIndexOf("/", end - 1))
      if (wanted.has(file.slice(0, end))) found.add(file.slice(0, end))
  return paths.filter((path) => found.has(bare(path)))
}

/** The `paths` that are neither on disk nor in the index, so git has nothing to stage for them and would stage none. */
export async function absent(top: string, paths: string[]) {
  const missing = new Set<string>()
  for (let i = 0; i < paths.length; i += CONCURRENCY)
    await Promise.all(
      paths.slice(i, i + CONCURRENCY).map((path) =>
        lstat(join(top, path)).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT" || error.code === "ENOTDIR") missing.add(path)
        }),
      ),
    )
  if (missing.size === 0) return []
  const gone = paths.filter((path) => missing.has(path))
  const index = await gitStdin(top, ["ls-files", "-z"], "")
  if (index.code !== 0) return []
  const tracked = new Set(withPathsIn(gone, index.stdout.split("\0")))
  return gone.filter((path) => !tracked.has(path))
}

const OUTSIDE = /outside of your sparse-checkout definition/

/**
 * The answer for staging `total` paths when `missing` weren't there any more and git answered `result` for the rest.
 * git stages everything else before it reports files outside a sparse checkout; `unstaged` lists what's left.
 */
export async function stageAnswer(
  result: GitResult,
  total: number,
  missing: string[],
  unstaged: () => Promise<string[] | undefined>,
): Promise<GitResult> {
  const outside = !result.ok && OUTSIDE.test(result.output) ? await unstaged() : []
  if (!outside || (!result.ok && outside.length === 0)) return result
  const left = missing.length + outside.length
  if (left === 0) return result
  const reasons = [
    missing.length > 0 &&
      `${nameSome(missing)} ${missing.length === 1 ? "is" : "are"} no longer there, so there was nothing to stage.`,
    outside.length > 0 &&
      `${nameSome(outside)} ${outside.length === 1 ? "is" : "are"} outside the sparse checkout, so git didn't stage ${outside.length === 1 ? "it" : "them"}.`,
    left < total ? "Everything else was staged." : "Nothing was staged.",
  ]
  return { ok: false, output: `error: ${reasons.filter(Boolean).join(" ")}` }
}
