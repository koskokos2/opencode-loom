import { isUtf8 } from "node:buffer"
import { type DiffSides, resolveSource, sourcesOf } from "./file-diff"
import { gitStdin } from "./git-command"

/** What decoding puts in place of bytes that aren't valid UTF-8. */
const REPLACED = "\uFFFD"

const pathOf = async (directory: string, args: string[], patch: string) => {
  const output = await gitStdin(directory, ["apply", ...args, "--recount", "--numstat", "-z", "-"], patch)
  return output.stdout.split("\0").find(Boolean)?.split("\t").slice(2).join("\t")
}

/**
 * Whether `patch` can hold bytes that decoding the diff has already replaced, so applying it would write the
 * replacement into the file. A file whose own text has the replacement character is valid UTF-8 and isn't affected.
 */
export async function patchLostBytes(
  directory: string,
  patch: string,
  mode: Extract<DiffSides["mode"], "staged" | "unstaged">,
) {
  if (!patch.includes(REPLACED)) return false
  const [oldPath, path] = await Promise.all([pathOf(directory, ["-R"], patch), pathOf(directory, [], patch)])
  // git rejects a patch it can't read, with a reason of its own.
  if (!path) return false
  const sources = sourcesOf({ directory, path, oldPath, mode, untracked: false })
  for (const source of [sources.old, sources.new]) {
    const side = source && (await resolveSource(directory, source))
    if (!side) continue
    const bytes = await side.read()
    if (!bytes || !isUtf8(bytes)) return true
  }
  return false
}
