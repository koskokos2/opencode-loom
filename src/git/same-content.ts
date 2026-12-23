import { readlink } from "node:fs/promises"
import { join } from "node:path"
import { gitStdin } from "./git-command"

const LINK = "120000"
const ESCAPES: Record<string, string> = { "\n": "\\n", "\r": "\\r" }
/** `path` as git reads it from a list with one path per line, where a bare one can't start with a quote. */
const quoted = (path: string) => `"${path.replace(/["\\\n\r]/g, (char) => ESCAPES[char] ?? `\\${char}`)}"`

/** The paths of `files` that hold exactly the content git has under their `id`. */
export async function sameContent(
  top: string,
  files: readonly { mode: string; id: string; path: string }[],
  timeout?: number,
) {
  const same = new Set<string>()
  const plain = files.filter((file) => file.mode !== LINK)
  if (plain.length > 0) {
    const paths = plain.map((file) => `${quoted(file.path)}\n`).join("")
    const hashed = await gitStdin(top, ["hash-object", "--stdin-paths"], paths, timeout)
    // git stops at a file it can't read, after answering for the ones before.
    const ids = hashed.stdout.split("\n")
    for (const [index, file] of plain.entries()) if (ids[index] === file.id) same.add(file.path)
  }
  for (const link of files.filter((file) => file.mode === LINK)) {
    const target = await readlink(join(top, link.path)).catch(() => undefined)
    if (target === undefined) continue
    const hashed = await gitStdin(top, ["hash-object", "--stdin"], target)
    if (hashed.stdout.trim() === link.id) same.add(link.path)
  }
  return same
}
