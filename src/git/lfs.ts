import { stat } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import type { ChangedFile } from "../rpc/git-types"
import { git, gitStdin } from "./git-command"

const LFS_PATCH_MAX = 4096
const LFS_LINE =
  /^[ +-](version https:\/\/git-lfs\.github\.com\/spec\/v1|oid sha256:[0-9a-f]{64}|size \d+|ext-\d+-\S+ sha256:[0-9a-f]{64})$/

// Every line in every hunk must belong to a pointer, so a text file that merely quotes one keeps its diff.
export const isLfsPatch = (patch: string) => {
  if (patch.length > LFS_PATCH_MAX) return false
  const start = patch.indexOf("\n@@")
  if (start === -1) return false
  let versions = 0
  for (const line of patch.slice(start + 1).split("\n")) {
    if (!line || line.startsWith("@@") || line.startsWith("\\")) continue
    if (!LFS_LINE.test(line)) return false
    if (line.startsWith("version", 1)) versions++
  }
  return versions > 0
}

const LFS_VERSION = "version https://git-lfs.github.com/spec/v1"
export const LFS_POINTER_MAX = 1024

export const parsePointer = (bytes: Buffer) => {
  const text = bytes.toString("latin1")
  if (!text.startsWith(LFS_VERSION)) return undefined
  const oid = /^oid sha256:([0-9a-f]{64})$/m.exec(text)?.[1]
  const size = Number(/^size (\d+)$/m.exec(text)?.[1] ?? NaN)
  return oid && Number.isFinite(size) ? { oid, size } : undefined
}

export const isLfsPath = async (directory: string, path: string, signal?: AbortSignal) => {
  const output = await git(directory, ["check-attr", "filter", "--", path], signal)
  return output.code === 0 && /: filter: lfs$/m.test(output.stdout)
}

/** Paths of `files` that Git LFS tracks. Repositories git-lfs hasn't set up skip the lookup, which runs every poll. */
export const lfsTracked = async (directory: string, files: readonly ChangedFile[]) => {
  const tracked = new Set<string>()
  if (files.length === 0) return tracked
  const objects = await lfsObjects(directory)
  if (!objects || !(await stat(dirname(objects)).catch(() => undefined))) return tracked
  const output = await gitStdin(
    directory,
    ["check-attr", "-z", "--stdin", "filter"],
    files.map((file) => file.path).join("\0") + "\0",
  )
  if (output.code !== 0) return tracked
  // "-z" output: path, attribute, value, each NUL-terminated.
  const parts = output.stdout.split("\0")
  for (let i = 0; i + 2 < parts.length; i += 3) if (parts[i + 2] === "lfs") tracked.add(parts[i])
  return tracked
}

// Kept until restart, except when git couldn't say.
const lfsObjectDirs = new Map<string, Promise<string | undefined>>()
export const lfsObjects = (directory: string) => {
  let dir = lfsObjectDirs.get(directory)
  if (!dir) {
    dir = Promise.all([
      git(directory, ["rev-parse", "--git-common-dir"]),
      git(directory, ["config", "--get", "lfs.storage"]),
    ]).then(([common, storage]) => {
      // git exits with 1 when lfs.storage isn't set.
      if (common.code !== 0 || (storage.code !== 0 && storage.code !== 1)) {
        lfsObjectDirs.delete(directory)
        return undefined
      }
      const gitDir = resolve(directory, common.stdout.trim())
      // git-lfs reads a relative lfs.storage against the git directory.
      const custom = storage.code === 0 ? storage.stdout.trim() : ""
      return join(custom ? resolve(gitDir, custom) : join(gitDir, "lfs"), "objects")
    })
    lfsObjectDirs.set(directory, dir)
  }
  return dir
}
