import { dropOldest } from "../lru"
import { lstat, open, stat } from "node:fs/promises"
import { join } from "node:path"
import { imageMime } from "../image-types"
import type { ChangedFile, Changes, GitResult } from "../rpc/git-types"
import { checkPaths, fail, git, gitStdin, MAX_FILES, parseNumstat, topLevel } from "./git-command"
import { lfsTracked } from "./lfs"

// Untracked files bigger than this get no line count; full-context diffs bigger than this fall back to compact context.
const MAX_COUNT_BYTES = 1024 * 1024
const BATCH = 200
const DISCARD_TIMEOUT_MS = 5 * 60_000
const COUNT_CONCURRENCY = 16
const COUNT_CACHE_MAX = MAX_FILES

// Non-fast-forward merges can clobber ignored files even with --no-overwrite-ignore. Check the
// merged tree rather than just the base tip so directory renames are included.
export async function checkMergeCheckout(folder: string, target: string): Promise<GitResult> {
  const directory = await topLevel(folder)
  const preview = await git(directory, ["merge-tree", "--write-tree", "--no-messages", "HEAD", target])
  const tree = preview.stdout.split("\n", 1)[0]
  // Exit 1 still yields a tree: Git can write conflict files before stopping.
  if (![0, 1].includes(preview.code) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree))
    return fail(preview, "Couldn't check the proposed merge tree.")
  const added = await git(directory, [
    "diff-tree",
    "-r",
    "-z",
    "--no-renames",
    "--name-only",
    "--diff-filter=AT",
    "HEAD",
    tree,
  ])
  if (added.code !== 0) return fail(added, "Couldn't check incoming paths.")
  if (added.stdout.includes("\uFFFD"))
    return { ok: false, output: "error: Couldn't safely decode incoming file names." }
  const candidates = new Set<string>()
  const directories = new Set<string>()
  try {
    for (const path of added.stdout.split("\0").filter(Boolean)) {
      let prefix = ""
      for (const part of path.split("/")) {
        prefix = prefix ? `${prefix}/${part}` : part
        if (directories.has(prefix) && prefix !== path) continue
        const entry = await lstat(join(directory, prefix)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error
        })
        if (!entry) break
        if (!entry.isDirectory() || prefix === path) {
          candidates.add(prefix)
          break
        }
        directories.add(prefix)
      }
    }
  } catch (error) {
    return { ok: false, output: `error: Couldn't inspect incoming paths: ${String(error)}` }
  }
  const paths = [...candidates]
  for (let i = 0; i < paths.length; i += BATCH) {
    const ignored = await git(directory, [
      "--literal-pathspecs",
      "ls-files",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
      "--no-empty-directory",
      "-z",
      "--",
      ...paths.slice(i, i + BATCH),
    ])
    if (ignored.code !== 0) return fail(ignored, "Couldn't check for ignored files.")
    if (ignored.stdout)
      return {
        ok: false,
        output: `error: Merge would overwrite ignored local files:\n${ignored.stdout.split("\0").filter(Boolean).join("\n")}`,
      }
  }
  return { ok: true, output: "" }
}

const countCache = new Map<string, { mtimeMs: number; size: number; added: number; binary: boolean }>()
const rememberCount = (path: string, entry: { mtimeMs: number; size: number; added: number; binary: boolean }) => {
  countCache.delete(path)
  if (countCache.size >= COUNT_CACHE_MAX) dropOldest(countCache)
  countCache.set(path, entry)
}

const countLines = async (path: string): Promise<{ added: number; binary: boolean; stamp?: string }> => {
  const info = await stat(path).catch(() => undefined)
  if (!info || !info.isFile()) return { added: 0, binary: false }
  const stamp = `${info.mtimeMs}:${info.size}`
  if (info.size > MAX_COUNT_BYTES) return { added: 0, binary: false, stamp }
  const cached = countCache.get(path)
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
    return { added: cached.added, binary: cached.binary, stamp }
  }
  const handle = await open(path, "r").catch(() => undefined)
  if (!handle) return { added: 0, binary: false, stamp }
  try {
    if (info.size === 0) return { added: 0, binary: false, stamp }
    const buffer = Buffer.allocUnsafe(info.size)
    const { bytesRead } = await handle.read(buffer, 0, info.size, 0)
    let newlines = 0
    for (let i = 0; i < bytesRead; i++) {
      const byte = buffer[i]
      if (byte === 0) {
        const result = { added: 0, binary: true }
        rememberCount(path, { mtimeMs: info.mtimeMs, size: info.size, ...result })
        return { ...result, stamp }
      }
      if (byte === 10) newlines++
    }
    const added = bytesRead === 0 ? 0 : newlines + (buffer[bytesRead - 1] === 10 ? 0 : 1)
    const result = { added, binary: false }
    rememberCount(path, { mtimeMs: info.mtimeMs, size: info.size, ...result })
    return { ...result, stamp }
  } finally {
    await handle.close()
  }
}

const mapLimited = async <T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> => {
  const results = Array.from<R>({ length: items.length })
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return results
}

// Two 32-bit FNV-1a variants and the length; a refresh is only skipped when all three match.
const fingerprint = (text: string) => {
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    a = Math.imul(a ^ code, 0x01000193)
    b = Math.imul(b ^ code, 0x5bd1e995)
  }
  return `${text.length.toString(36)}.${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`
}

/**
 * The working copy's changes. With `since`, the version the caller already has, an identical result comes back as
 * `unchanged` with no files, which spares sending and applying thousands of entries on every poll.
 */
export async function listChanges(directory: string, signal?: AbortSignal, since?: string): Promise<Changes> {
  const [status, unstagedStat, stagedStat] = await Promise.all([
    git(directory, ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"], signal),
    git(directory, ["diff", "--numstat", "-z", "--no-ext-diff"], signal),
    git(directory, ["diff", "--cached", "--numstat", "-z", "--no-ext-diff"], signal),
  ])
  if (status.code !== 0) throw new Error(status.stderr.trim() || "git status failed")
  const top = await topLevel(directory, signal)
  const unstagedCounts = parseNumstat(unstagedStat.stdout)
  const stagedCounts = parseNumstat(stagedStat.stdout)

  let branch: string | undefined
  const files: ChangedFile[] = []
  const untrackedIndices: number[] = []
  const workStamps: string[] = []
  const indexHashes = new Map<number, string>()
  // Entries past MAX_FILES are only counted, so the panel can say how many it isn't listing.
  let total = 0
  const parts = status.stdout.split("\0")
  for (let index = 0; index < parts.length; index++) {
    const entry = parts[index]
    if (!entry) continue
    if (entry.startsWith("# branch.head ")) {
      const head = entry.slice("# branch.head ".length)
      if (head !== "(detached)") branch = head
      continue
    }
    if (entry.startsWith("#")) continue
    const kind = entry[0]
    let path: string
    let oldPath: string | undefined
    let xy = ".."
    if (kind === "?") path = entry.slice(2)
    else if (kind === "1") {
      xy = entry.slice(2, 4)
      path = entry.split(" ").slice(8).join(" ")
    } else if (kind === "2") {
      xy = entry.slice(2, 4)
      path = entry.split(" ").slice(9).join(" ")
      oldPath = parts[++index]
    } else if (kind === "u") {
      xy = "UU"
      path = entry.split(" ").slice(10).join(" ")
    } else continue

    if (++total > MAX_FILES) continue
    const staged = kind === "u" ? "U" : xy[0] !== "." ? xy[0] : undefined
    const unstaged = kind === "?" ? "?" : kind === "u" ? "U" : xy[1] !== "." ? xy[1] : undefined
    const stagedCount = stagedCounts.get(path)
    const unstagedCount = unstagedCounts.get(path)
    if (kind === "?") untrackedIndices.push(files.length)
    // Porcelain v2 "1 XY sub mH mI mW hH hI path" and "2 … hH hI X<score> path" both carry the index blob at field 7.
    else if (kind !== "u") indexHashes.set(files.length, entry.split(" ", 8)[7])
    files.push({
      path,
      ...(oldPath ? { oldPath } : {}),
      ...(staged ? { staged } : {}),
      ...(unstaged ? { unstaged } : {}),
      stagedAdded: stagedCount?.added ?? 0,
      stagedDeleted: stagedCount?.deleted ?? 0,
      unstagedAdded: unstagedCount?.added ?? 0,
      unstagedDeleted: unstagedCount?.deleted ?? 0,
      binary: !!(stagedCount?.binary || unstagedCount?.binary),
    })
  }
  // An LFS file's line counts measure its pointer, not its content, so it reads as the binary change it stands for.
  // Untracked files aren't pointers yet and git diffs their real content, so they keep their own line counts.
  const lfs = await lfsTracked(top, files)
  for (const file of files) {
    if (!lfs.has(file.path) || file.unstaged === "?") continue
    file.binary = true
    file.stagedAdded = file.stagedDeleted = file.unstagedAdded = file.unstagedDeleted = 0
  }
  if (untrackedIndices.length > 0) {
    const counted = await mapLimited(untrackedIndices, COUNT_CONCURRENCY, (fileIndex) =>
      countLines(join(top, files[fileIndex].path)),
    )
    for (let i = 0; i < untrackedIndices.length; i++) {
      const file = files[untrackedIndices[i]]
      const info = counted[i]
      workStamps[untrackedIndices[i]] = info.stamp ?? ""
      if (!file.binary) file.unstagedAdded = info.added
      if (info.binary) file.binary = true
      if (info.stamp && (file.binary || imageMime(file.path))) file.stamp = `:${info.stamp}`
    }
  }
  const stamped: number[] = []
  for (let i = 0; i < files.length; i++)
    if (files[i].unstaged !== "?" && (files[i].unstaged || files[i].binary || imageMime(files[i].path))) stamped.push(i)
  if (stamped.length > 0) {
    const stamps = await mapLimited(stamped, COUNT_CONCURRENCY, async (fileIndex) => {
      const file = files[fileIndex]
      const info = file.unstaged ? await lstat(join(top, file.path)).catch(() => undefined) : undefined
      workStamps[fileIndex] = info ? `${info.mtimeMs}:${info.ctimeMs}:${info.size}` : ""
      return file.binary || imageMime(file.path)
        ? `${indexHashes.get(fileIndex) ?? ""}:${info ? `${info.mtimeMs}:${info.size}` : ""}`
        : undefined
    })
    for (let i = 0; i < stamped.length; i++) if (stamps[i] !== undefined) files[stamped[i]].stamp = stamps[i]
  }
  const result = { ...(branch ? { branch } : {}), files, total, truncated: total > files.length }
  // Equal line counts can hide a changed index, HEAD or working file during confirmation.
  const version = fingerprint(JSON.stringify([result, status.stdout, workStamps]))
  if (since === version)
    return { ...(branch ? { branch } : {}), files: [], total, truncated: result.truncated, version, unchanged: true }
  return { ...result, version }
}

const batched = async (directory: string, paths: string[], build: (batch: string[]) => string[]) => {
  for (let index = 0; index < paths.length; index += BATCH) {
    const output = await git(directory, ["--literal-pathspecs", ...build(paths.slice(index, index + BATCH))])
    if (output.code !== 0) return fail(output, "git failed")
  }
  return { ok: true, output: "" }
}

// A single index transaction keeps observers from seeing a partly staged
// selection. Pass large lists over stdin instead of splitting the write.
async function updateIndex(directory: string, paths: string[], args: string[]): Promise<GitResult> {
  const command = ["--literal-pathspecs", ...args]
  const output =
    paths.length > BATCH
      ? await gitStdin(
          directory,
          [...command, "--pathspec-from-file=-", "--pathspec-file-nul"],
          paths.join("\0") + "\0",
          180_000,
        )
      : await git(directory, [...command, "--", ...paths])
  return output.code === 0 ? { ok: true, output: "" } : fail(output, "git failed")
}

export async function stage(directory: string, paths: string[]): Promise<GitResult> {
  if (paths.length === 0) return { ok: true, output: "" }
  if (!checkPaths(paths)) return { ok: false, output: "Invalid path" }
  return updateIndex(await topLevel(directory), paths, ["add", "-A"])
}

export async function unstage(folder: string, paths: string[]): Promise<GitResult> {
  if (paths.length === 0) return { ok: true, output: "" }
  if (!checkPaths(paths)) return { ok: false, output: "Invalid path" }
  const directory = await topLevel(folder)
  const head = await git(directory, ["rev-parse", "--verify", "--quiet", "HEAD"])
  return updateIndex(directory, paths, head.code === 0 ? ["restore", "--staged"] : ["rm", "--cached", "-r", "-q"])
}

// Discards working-copy changes: tracked files go back to the index version, untracked files are deleted.
export async function revert(folder: string, tracked: string[], untracked: string[]): Promise<GitResult> {
  if (!checkPaths([...tracked, ...untracked])) return { ok: false, output: "Invalid path" }
  const directory = await topLevel(folder)
  if (tracked.length > 0) {
    const result = await batched(directory, tracked, (batch) => ["restore", "--worktree", "--", ...batch])
    if (!result.ok) return result
  }
  if (untracked.length > 0) return batched(directory, untracked, (batch) => ["clean", "-f", "-q", "--", ...batch])
  return { ok: true, output: "" }
}

const IN_PROGRESS = [
  ["MERGE_HEAD", "merge"],
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["sequencer", "cherry-pick"],
] as const

/** The git operation stopped partway in this worktree, such as a merge waiting for conflicts to be resolved. */
export async function operationInProgress(directory: string) {
  const gitDir = await git(directory, ["rev-parse", "--absolute-git-dir"])
  if (gitDir.code !== 0) return undefined
  for (const [marker, operation] of IN_PROGRESS) {
    if (
      await stat(join(gitDir.stdout.trim(), marker)).then(
        () => true,
        () => false,
      )
    )
      return operation
  }
  return undefined
}

// Untracked folders under `directory` that are git repositories or worktrees themselves, relative to the top level.
async function nestedRepos(directory: string) {
  const [top, status] = await Promise.all([
    git(directory, ["rev-parse", "--show-toplevel"]),
    git(directory, ["status", "--porcelain", "-z", "--untracked-files=normal", "--", "."]),
  ])
  if (top.code !== 0 || status.code !== 0) return []
  const folders = status.stdout
    .split("\0")
    .filter((entry) => entry.startsWith("?? ") && entry.endsWith("/"))
    .map((entry) => entry.slice(3))
  const found = await Promise.all(
    folders.map((path) =>
      stat(join(top.stdout.trim(), path, ".git")).then(
        () => path,
        () => undefined,
      ),
    ),
  )
  return found.filter((path): path is string => !!path)
}

// Moves everything under `directory` into a named stash, leaving it at HEAD: staged and unstaged edits and untracked
// files. Ignored files stay. Scoped to the folder, so a folder inside a larger checkout leaves the rest alone.
export async function discardAll(directory: string, message: string): Promise<GitResult> {
  // Resetting files would leave the operation itself unfinished, so the next commit would still complete it.
  const operation = await operationInProgress(directory)
  if (operation) return { ok: false, output: `Finish or abort the ${operation} first.` }
  // git can't stash a nested repository: it records only a reference to it and leaves the files, so it would show up
  // as a change again after every discard. They're left out and reported instead.
  const nested = await nestedRepos(directory)
  // Stashing a large untracked tree can take minutes.
  const stashed = await git(
    directory,
    [
      "stash",
      "push",
      "--include-untracked",
      "-m",
      message,
      "--",
      ".",
      ...nested.map((path) => `:(top,exclude,literal)${path}`),
    ],
    undefined,
    DISCARD_TIMEOUT_MS,
  )
  // Stash positions are shared with other worktrees, so the stash is found by its unique message.
  const list = await git(directory, ["stash", "list", "--format=%H%x09%gs"])
  const saved = list.stdout
    .split("\n")
    .find((line) => line.endsWith(`: ${message}`))
    ?.split("\t")[0]
  if (stashed.code !== 0) {
    const result = fail(stashed, "Couldn't stash the changes.")
    // git saves the stash before removing files, so a run stopped partway can leave both the stash and some files.
    return saved
      ? {
          ...result,
          stashBackup: saved,
          output: `${result.output}\nStash ${saved} holds the changes; check the folder for any left behind.`,
        }
      : result
  }
  // Nested repositories and submodule edits stay where they are; git can't stash them.
  const after = await git(directory, ["status", "--porcelain", "--untracked-files=normal", "--", "."])
  const remaining =
    after.code === 0
      ? after.stdout
          .split("\n")
          .filter(Boolean)
          .map((line) => line.slice(3))
      : []
  return {
    ok: true,
    output: stashed.stdout.trim(),
    ...(saved && { stashBackup: saved }),
    ...(remaining.length > 0 && { remaining }),
  }
}

/** Applies a single-hunk or partial-line unified patch to stage, unstage, or discard. */
export async function applyPatch(
  directory: string,
  patch: string,
  target: "stage" | "unstage" | "discard",
): Promise<GitResult> {
  if (!patch.trim()) return { ok: false, output: "Empty patch" }
  const args =
    target === "stage"
      ? ["apply", "--cached", "--recount", "--whitespace=nowarn", "-"]
      : target === "unstage"
        ? ["apply", "--cached", "-R", "--recount", "--whitespace=nowarn", "-"]
        : ["apply", "-R", "--recount", "--whitespace=nowarn", "-"]
  const output = await gitStdin(await topLevel(directory), args, patch)
  return output.code === 0 ? { ok: true, output: "" } : fail(output, "git apply failed")
}
