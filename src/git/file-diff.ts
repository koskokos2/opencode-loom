import { execFile } from "node:child_process"
import { lstat, readFile } from "node:fs/promises"
import { join } from "node:path"
import { imageMime } from "../image-types"
import type { DiffMode, FileDiff, FileImage, ImageSide } from "../rpc/git-types"
import { checkPaths, ENV, git, MAX_PATCH_BYTES, REVISION, TIMEOUT_MS, topLevel } from "./git-command"
import { isLfsPatch, isLfsPath, LFS_POINTER_MAX, lfsObjects, parsePointer } from "./lfs"

const MAX_FULL_CONTEXT_BYTES = 2 * 1024 * 1024
// Enough context to include every line of nearly any file, so the panel can expand unchanged stretches locally.
const FULL_CONTEXT = "-U100000"
const COMPACT_CONTEXT = "-U20"

export async function fileDiff(
  request: {
    directory: string
    path: string
    oldPath?: string
    mode: DiffMode
    untracked: boolean
    ignoreWhitespace?: boolean
    from?: string
    to?: string
  },
  signal?: AbortSignal,
): Promise<FileDiff> {
  const input = { ...request, directory: await topLevel(request.directory, signal) }
  if (!checkPaths([input.path, ...(input.oldPath ? [input.oldPath] : [])])) throw new Error("Invalid path")
  if (input.mode === "range" && !(input.from && input.to && REVISION.test(input.from) && REVISION.test(input.to)))
    throw new Error("Invalid revision")
  const paths = input.oldPath && input.mode !== "unstaged" ? [input.oldPath, input.path] : [input.path]
  const buildArgs = (contextFlag: string) => {
    const base = ["diff", "--no-color", "--no-ext-diff", contextFlag]
    if (input.ignoreWhitespace && !input.untracked) base.push("-w")
    // An untracked file has no index or HEAD version, so it is compared with nothing; exit code 1 means "differs".
    return input.untracked
      ? [...base, "--no-index", "--", "/dev/null", input.path]
      : input.mode === "range"
        ? [...base, "-M", input.from ?? "", input.to ?? "", "--", ...paths]
        : input.mode === "staged"
          ? [...base, "--cached", "-M", "--", ...paths]
          : input.mode === "all"
            ? [...base, "HEAD", "-M", "--", ...paths]
            : [...base, "--", ...paths]
  }
  let output = await git(input.directory, buildArgs(FULL_CONTEXT), signal)
  const fullTooBig =
    output.stderr.includes("maxBuffer") || (output.code === 0 && output.stdout.length > MAX_FULL_CONTEXT_BYTES)
  // Huge files with small edits fall back to compact context so the diff stays fast over RPC instead of failing.
  if (fullTooBig && !input.untracked) {
    output = await git(input.directory, buildArgs(COMPACT_CONTEXT), signal)
  }
  if (output.code !== 0 && !(input.untracked && output.code === 1)) {
    if (output.stderr.includes("maxBuffer")) return { patch: "", binary: false, tooLarge: true }
    throw new Error(output.stderr.trim() || "git diff failed")
  }
  if (output.stdout.length > MAX_PATCH_BYTES) return { patch: "", binary: false, tooLarge: true }
  const patch = output.stdout
  // With git-lfs installed, git diffs the pointer files; show those as the binary change they stand for.
  if (isLfsPatch(patch)) {
    const oldSize = Number(/^[ -]size (\d+)$/m.exec(patch)?.[1] ?? NaN)
    const newSize = Number(/^[ +]size (\d+)$/m.exec(patch)?.[1] ?? NaN)
    return {
      patch: "",
      binary: true,
      tooLarge: false,
      lfs: true,
      ...(Number.isFinite(oldSize) ? { oldSize } : {}),
      ...(Number.isFinite(newSize) ? { newSize } : {}),
    }
  }
  // A conflicted file's combined diff says just "Binary files differ", without the paths.
  if (!/^Binary files (.* )?differ$/m.test(patch)) return { patch, binary: false, tooLarge: false }
  const sources = sourcesOf(input)
  const [before, after, lfsAttr] = await Promise.all([
    sources.old ? sideInfo(input.directory, sources.old, signal) : undefined,
    sideInfo(input.directory, sources.new, signal),
    isLfsPath(input.directory, input.path, signal),
  ])
  return {
    patch: "",
    binary: true,
    tooLarge: false,
    ...(lfsAttr || before?.lfs || after?.lfs ? { lfs: true } : {}),
    ...(before && after && before.lfs !== after.lfs ? { lfsMove: after.lfs ? ("in" as const) : ("out" as const) } : {}),
    ...(before ? { oldSize: before.size } : {}),
    ...(after ? { newSize: after.size } : {}),
  }
}

type DiffSides = {
  directory: string
  path: string
  oldPath?: string
  mode: DiffMode
  untracked: boolean
  from?: string
  to?: string
}
/** A blob spec, with the "ours" stage to fall back on while the index entry is conflicted; or a working-tree path. */
type Source = { blob: string; conflict?: string } | { file: string }

// Callers pass the top level as the directory, where `<rev>:./<path>` and `:./<path>` name the repository-root path.
const sourcesOf = (input: DiffSides): { old?: Source; new: Source } => {
  const { path } = input
  const oldPath = input.oldPath ?? path
  const index = { blob: `:./${path}`, conflict: `:2:./${path}` }
  if (input.untracked) return { new: { file: path } }
  switch (input.mode) {
    case "range":
      return { old: { blob: `${input.from}:./${oldPath}` }, new: { blob: `${input.to}:./${path}` } }
    case "staged":
      return { old: { blob: `HEAD:./${oldPath}` }, new: index }
    case "all":
      return { old: { blob: `HEAD:./${oldPath}` }, new: { file: path } }
    case "unstaged":
    default:
      return { old: index, new: { file: path } }
  }
}

/** A side that exists: its size and a reader for its bytes. */
type Resolved = { size: number; read: () => Promise<Buffer | undefined> }

const resolveSource = async (
  directory: string,
  source: Source,
  signal?: AbortSignal,
): Promise<Resolved | undefined> => {
  if ("file" in source) {
    const path = join(directory, source.file)
    // lstat: git shows a symlink as its target path, and following it could read files outside the repository.
    const info = await lstat(path).catch(() => undefined)
    if (!info?.isFile()) return undefined
    return { size: info.size, read: () => readFile(path, { signal }).catch(() => undefined) }
  }
  for (const spec of source.conflict ? [source.blob, source.conflict] : [source.blob]) {
    const output = await git(directory, ["cat-file", "-s", spec], signal)
    const size = Number(output.stdout.trim())
    if (output.code === 0 && Number.isFinite(size))
      return { size, read: () => gitBytes(directory, ["cat-file", "blob", spec], signal) }
  }
  return undefined
}

const gitBytes = (directory: string, args: string[], signal?: AbortSignal) =>
  new Promise<Buffer | undefined>((resolve) => {
    execFile(
      "git",
      ["-C", directory, ...args],
      { timeout: TIMEOUT_MS, maxBuffer: MAX_IMAGE_BYTES + 1, signal, env: ENV, encoding: "buffer", windowsHide: true },
      (error, stdout) => resolve(error ? undefined : stdout),
    )
  })
const MAX_IMAGE_BYTES = 8 * 1024 * 1024

/** A side's size, reading through a Git LFS pointer to the size of the file it stands for. */
const sideInfo = async (directory: string, source: Source, signal?: AbortSignal) => {
  const side = await resolveSource(directory, source, signal)
  if (!side) return undefined
  if (side.size > LFS_POINTER_MAX) return { size: side.size, lfs: false }
  const bytes = await side.read()
  const pointer = bytes && parsePointer(bytes)
  return pointer ? { size: pointer.size, lfs: true } : { size: side.size, lfs: false }
}

const imageSide = async (directory: string, source: Source, signal?: AbortSignal): Promise<ImageSide | undefined> => {
  const side = await resolveSource(directory, source, signal)
  if (!side) return undefined
  if (side.size > MAX_IMAGE_BYTES) return { size: side.size, reason: "tooLarge" }
  const bytes = await side.read()
  if (!bytes) return undefined
  const pointer = side.size <= LFS_POINTER_MAX ? parsePointer(bytes) : undefined
  if (!pointer) return { size: bytes.length, data: bytes.toString("base64") }
  // Only the local LFS cache is read, so previewing never downloads.
  if (pointer.size > MAX_IMAGE_BYTES) return { size: pointer.size, lfs: true, reason: "tooLarge" }
  const objects = await lfsObjects(directory)
  const object =
    objects &&
    (await readFile(join(objects, pointer.oid.slice(0, 2), pointer.oid.slice(2, 4), pointer.oid), { signal }).catch(
      () => undefined,
    ))
  return object
    ? { size: pointer.size, lfs: true, data: object.toString("base64") }
    : { size: pointer.size, lfs: true, reason: "lfsMissing" }
}

/** Both sides of an image file for a preview; sides over the size limit or not downloaded from LFS come without data. */
export async function fileImage(request: DiffSides, signal?: AbortSignal): Promise<FileImage> {
  const input = { ...request, directory: await topLevel(request.directory, signal) }
  if (!checkPaths([input.path, ...(input.oldPath ? [input.oldPath] : [])])) throw new Error("Invalid path")
  if (!imageMime(input.path)) throw new Error("Not an image")
  if (input.mode === "range" && !(input.from && input.to && REVISION.test(input.from) && REVISION.test(input.to)))
    throw new Error("Invalid revision")
  const sources = sourcesOf(input)
  const [before, after] = await Promise.all([
    sources.old ? imageSide(input.directory, sources.old, signal) : undefined,
    imageSide(input.directory, sources.new, signal),
  ])
  return { ...(before ? { old: before } : {}), ...(after ? { new: after } : {}) }
}
