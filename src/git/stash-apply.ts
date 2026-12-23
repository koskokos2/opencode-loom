import { git } from "./git-command"
import { sameContent } from "./same-content"

/**
 * Arguments that put `stash` back, staged and unstaged as it was. git applies the staged part as a patch, which a setting
 * for whitespace errors would change or stop.
 */
export const applyStash = (stash: string) => ["-c", "apply.whitespace=nowarn", "stash", "apply", "--index", stash]

/**
 * Whether a failed `git stash apply --index` of `sha` restored everything after all. A file deleted from the index but
 * still there is in the stash twice, and git reports an error when the second copy finds the first in place.
 */
export async function appliedAnyway(top: string, sha: string, output: string, timeout?: number) {
  const problems = output.split("\n").filter((line) => /^(?:error|fatal|CONFLICT)\b/.test(line))
  if (problems.length !== 1 || !problems[0].startsWith("error: could not restore untracked files from stash"))
    return false
  const listed = await git(top, ["ls-tree", "-r", "-z", `${sha}^3`])
  if (listed.code !== 0 || listed.stdout.includes("\uFFFD")) return false
  const files = listed.stdout
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [mode, , id] = entry.slice(0, entry.indexOf("\t")).split(" ")
      return { mode, id, path: entry.slice(entry.indexOf("\t") + 1) }
    })
  const same = await sameContent(top, files, timeout)
  return files.every((file) => same.has(file.path))
}
