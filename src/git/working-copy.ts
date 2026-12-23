import { dropOldest } from "../lru"
import { lstat, mkdir, open, stat } from "node:fs/promises"
import { join } from "node:path"
import type { ChangedFile, Changes, GitResult } from "../rpc/git-types"
import {
  checkPaths,
  fail,
  git,
  gitStdin,
  MAX_FILES,
  nameSome,
  parseNumstat,
  topLevel,
  WORKING_STATUS,
} from "./git-command"
import { overwrittenBy, rebaseRefusal, stashRefusal } from "./ignored-files"
import { lfsTracked } from "./lfs"
import { exclude, holdNewFiles, leftBehind, localChanges, noteUncovered } from "./local-changes"
import { obstacles } from "./obstacles"
import { patchLostBytes } from "./patch-text"
import { absent, outermost, stageAnswer, withPathsIn } from "./stage-paths"
import { conflicts, hiddenEditsReason, needsWholeStash } from "./stash-checks"

// Untracked files bigger than this get no line count; full-context diffs bigger than this fall back to compact context.
const MAX_COUNT_BYTES = 1024 * 1024
const BATCH = 200
export const DISCARD_TIMEOUT_MS = 5 * 60_000
/** Adding or restoring even one file can run it through a slow filter, or read gigabytes. */
export const FILES_TIMEOUT_MS = 3 * 60_000
const COUNT_CONCURRENCY = 16
const COUNT_CACHE_MAX = MAX_FILES

// Non-fast-forward merges can clobber ignored files even with --no-overwrite-ignore. Check the
// merged tree rather than just the base tip so directory renames are included.
export async function checkMergeCheckout(folder: string, target: string, rebase = false): Promise<GitResult> {
  const directory = await topLevel(folder)
  const preview = await git(directory, ["merge-tree", "--write-tree", "--no-messages", "HEAD", target])
  const tree = preview.stdout.split("\n", 1)[0]
  // Exit 1 still yields a tree: Git can write conflict files before stopping.
  if (![0, 1].includes(preview.code) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree))
    return fail(preview, "Couldn't check the proposed merge tree.")
  try {
    const refused = rebase && (await rebaseRefusal(directory, target))
    if (refused) return { ok: false, output: refused }
    const ignored = await overwrittenBy(directory, tree)
    if (ignored.length > 0)
      return { ok: false, output: `error: Merge would overwrite ignored local files:\n${ignored.join("\n")}` }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { ok: false, output: /^(?:error|fatal):/.test(reason) ? reason : `error: ${reason}` }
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
  const stamp = `${info.mtimeMs}:${info.ctimeMs}:${info.size}`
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
  const [status, top, unstagedStat, stagedStat] = await Promise.all([
    git(directory, WORKING_STATUS, signal),
    topLevel(directory, signal),
    git(directory, ["diff", "--numstat", "-z", "--no-ext-diff"], signal),
    git(directory, ["diff", "--cached", "--numstat", "-z", "--no-ext-diff"], signal),
  ])
  if (status.code !== 0) throw new Error(status.stderr.trim() || "git status failed")
  const unstagedCounts = parseNumstat(unstagedStat.stdout)
  const stagedCounts = parseNumstat(stagedStat.stdout)

  let branch: string | undefined
  const files: ChangedFile[] = []
  const untrackedIndices: number[] = []
  const workStamps: string[] = []
  const submodules = new Map<number, string>()
  const blobs: string[] = []
  /** Files whose deletion is staged, by path, with their place in `files`. */
  const deleted = new Map<string, number>()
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

    // A file deleted from the index but still there comes as two records. It's one changed file.
    const twin = kind === "?" ? deleted.get(path) : undefined
    if (twin !== undefined) {
      if (twin >= files.length) continue
      files[twin].unstaged = "?"
      untrackedIndices.push(twin)
      continue
    }
    if (kind === "1" && xy === "D.") deleted.set(path, files.length)
    if (++total > MAX_FILES) continue
    const staged = kind === "u" ? "U" : xy[0] !== "." ? xy[0] : undefined
    const unstaged = kind === "?" ? "?" : kind === "u" ? "U" : xy[1] !== "." ? xy[1] : undefined
    const stagedCount = stagedCounts.get(path)
    const unstagedCount = unstagedCounts.get(path)
    if (kind === "?") untrackedIndices.push(files.length)
    // Porcelain v2 "1 XY sub mH mI mW hH hI path" and "2 … hH hI X<score> path" carry HEAD's and the index's blobs, and
    // "u XY sub m1 m2 m3 mW h1 h2 h3 path" a conflict's three.
    else blobs[files.length] = (kind === "u" ? entry.split(" ", 10).slice(7) : entry.split(" ", 8).slice(6)).join(" ")
    if (kind !== "?" && entry[5] === "S" && unstaged) submodules.set(files.length, entry.slice(5, 9))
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
    }
  }
  const stamped: number[] = []
  for (let i = 0; i < files.length; i++) if (files[i].unstaged && files[i].unstaged !== "?") stamped.push(i)
  await mapLimited(stamped, COUNT_CONCURRENCY, async (fileIndex) => {
    const path = join(top, files[fileIndex].path)
    const state = submodules.get(fileIndex)
    if (state) {
      // Committing or switching inside a submodule leaves its folder's own times alone.
      const head = await git(path, ["rev-parse", "HEAD"], signal)
      workStamps[fileIndex] = `${state}:${head.stdout.trim()}`
      return
    }
    const info = await lstat(path).catch(() => undefined)
    workStamps[fileIndex] = info ? `${info.mtimeMs}:${info.ctimeMs}:${info.size}` : ""
  })
  // Hashed, as a list can hold tens of thousands of these.
  for (let i = 0; i < files.length; i++) files[i].stamp = fingerprint(`${blobs[i] ?? ""}|${workStamps[i] ?? ""}`)
  const result = { ...(branch ? { branch } : {}), files, total, truncated: total > files.length }
  // Equal line counts can hide a changed index, HEAD or working file during confirmation.
  const version = fingerprint(JSON.stringify([result, status.stdout, workStamps]))
  if (since === version)
    return { ...(branch ? { branch } : {}), files: [], total, truncated: result.truncated, version, unchanged: true }
  return { ...result, version }
}

const batched = async (directory: string, paths: string[], build: (batch: string[]) => string[]) => {
  for (let index = 0; index < paths.length; index += BATCH) {
    const output = await git(
      directory,
      ["--literal-pathspecs", ...build(paths.slice(index, index + BATCH))],
      undefined,
      FILES_TIMEOUT_MS,
    )
    if (output.code !== 0) return fail(output, "git failed")
  }
  return { ok: true, output: "" }
}

// A single index transaction keeps observers from seeing a partly staged
// selection. Pass large lists over stdin instead of splitting the write.
async function updateIndex(
  directory: string,
  paths: string[],
  args: string[],
  timeout = FILES_TIMEOUT_MS,
): Promise<GitResult> {
  const command = ["--literal-pathspecs", ...args]
  const output =
    paths.length > BATCH
      ? await gitStdin(
          directory,
          [...command, "--pathspec-from-file=-", "--pathspec-file-nul"],
          paths.join("\0") + "\0",
          timeout,
        )
      : await git(directory, [...command, "--", ...paths], undefined, timeout)
  return output.code === 0 ? { ok: true, output: "" } : fail(output, "git failed")
}

export async function stage(folder: string, paths: string[], timeout = FILES_TIMEOUT_MS): Promise<GitResult> {
  if (paths.length === 0) return { ok: true, output: "" }
  if (!checkPaths(paths)) return { ok: false, output: "Invalid path" }
  const directory = await topLevel(folder)
  const entries = await trackedChanges(directory)
  if ("ok" in entries) return entries
  const chosen = withOldPaths([...new Set(paths)], entries, "unstaged")
  const staged = new Set(entries.flatMap((entry) => (entry.staged === "D" ? [entry.path] : [entry.oldPath])))
  let gone: string[] = []
  let result: GitResult = { ok: true, output: "" }
  // One unknown path makes git stage nothing, and an agent can delete a file at any moment.
  for (let attempt = 0; attempt < 3; attempt++) {
    gone = await absent(directory, chosen)
    const unknown = new Set(gone)
    const there = chosen.filter((path) => !unknown.has(path))
    result = there.length > 0 ? await updateIndex(directory, there, ["add", "-A"], timeout) : { ok: true, output: "" }
    if (result.ok || !/did not match any files/.test(result.output)) break
  }
  const missing = gone.filter((path) => !staged.has(path))
  return stageAnswer(result, chosen.length, missing, async () => {
    const changes = await localChanges(directory)
    if (!changes) return undefined
    const files = changes.lines.filter((line) => line[1] !== " ").map((line) => line.slice(3))
    return withPathsIn(chosen, [...files, ...changes.nested])
  })
}

export async function unstage(folder: string, paths: string[]): Promise<GitResult> {
  if (paths.length === 0) return { ok: true, output: "" }
  if (!checkPaths(paths)) return { ok: false, output: "Invalid path" }
  const directory = await topLevel(folder)
  const head = await git(directory, ["rev-parse", "--verify", "--quiet", "HEAD"])
  if (head.code !== 0) return updateIndex(directory, paths, ["rm", "--cached", "-r", "-q", "-f"])
  const entries = await trackedChanges(directory)
  if ("ok" in entries) return entries
  return updateIndex(directory, outermost(withOldPaths(paths, entries, "staged")), ["restore", "--staged"])
}

type TrackedChange = { path: string; oldPath: string; staged: string; unstaged: string; submodule: boolean }

/** Changed tracked files as `git status` lists them, with `oldPath` set for the renames and copies it pairs up. */
async function trackedChanges(directory: string) {
  const status = await git(directory, [
    ...WORKING_STATUS.slice(0, -1),
    "--untracked-files=no",
    "--ignore-submodules=none",
  ])
  if (status.code !== 0) return fail(status, "git status failed")
  const files: TrackedChange[] = []
  const parts = status.stdout.split("\0")
  for (let index = 0; index < parts.length; index++) {
    const entry = parts[index]
    const moved = entry.startsWith("2 ")
    const fields = { "1": 8, "2": 9, u: 10 }[entry.slice(0, entry.indexOf(" "))]
    if (!fields) continue
    const path = entry.split(" ").slice(fields).join(" ")
    const oldPath = moved ? parts[++index] : ""
    const [staged, unstaged] = entry.startsWith("u ") ? "UU" : entry.slice(2, 4)
    files.push({ path, oldPath, staged, unstaged, submodule: entry[5] === "S" })
  }
  return files
}

/**
 * `paths` and the old paths of the renames they cover. The list shows a rename as one file at its new path, while git
 * records its old path separately, as a deletion.
 */
function withOldPaths(paths: string[], entries: TrackedChange[], side: "staged" | "unstaged") {
  const all = new Set(paths)
  const given = new Set(paths)
  const covered = (path: string) => {
    for (let end = path.length; end > 0; end = path.lastIndexOf("/", end - 1))
      if (given.has(path.slice(0, end))) return true
    return false
  }
  for (const entry of entries) if (entry[side] === "R" && covered(entry.path)) all.add(entry.oldPath)
  return [...all]
}

// Discards working-copy changes: tracked files go back to the index version, untracked files are deleted. A file from
// `git add -N` has no index version to go back to, so it's deleted as well.
export async function revert(folder: string, tracked: string[], untracked: string[]): Promise<GitResult> {
  if (!checkPaths([...tracked, ...untracked])) return { ok: false, output: "Invalid path" }
  const directory = await topLevel(folder)
  const entries = tracked.length > 0 ? await trackedChanges(directory) : []
  if ("ok" in entries) return entries
  const given = new Set(tracked)
  const chosen = new Set(tracked)
  const listed = entries.filter((file) => given.has(file.path))
  const submodules = listed.filter((file) => file.submodule).map((file) => file.path)
  // The index holds several versions of a conflicted file, and none of them is the one to go back to.
  const conflicted = listed.filter((file) => file.unstaged === "U").map((file) => file.path)
  for (const path of conflicted) chosen.delete(path)
  const added = listed.filter((file) => "ARC".includes(file.unstaged))
  for (const file of added) {
    chosen.delete(file.path)
    // Its content is only at the new path until the old one is restored.
    if (file.unstaged === "R") chosen.add(file.oldPath)
  }
  const gone = listed.filter((file) => "DT".includes(file.unstaged) && !file.submodule).map((file) => file.path)
  gone.push(...added.filter((file) => file.unstaged === "R").map((file) => file.oldPath))
  const blocking = await obstacles(directory, gone, new Set([...untracked, ...added.map((file) => file.path)]))
  if (blocking.length > 0)
    return {
      ok: false,
      output: `error: Nothing was discarded. ${nameSome(blocking)} took the place of a file to restore and would be deleted. Move or discard ${blocking.length === 1 ? "it" : "them"} first.`,
    }
  const restore = ["restore", "--worktree", "--no-recurse-submodules", "--"]
  const restored = await batched(directory, [...chosen], (batch) => [...restore, ...batch])
  if (!restored.ok) return restored
  const paths = added.map((file) => file.path)
  const removed = await batched(directory, paths, (batch) => ["rm", "-f", "-q", "--", ...batch])
  if (!removed.ok) return removed
  const cleaned = await batched(directory, untracked, (batch) => ["clean", "-f", "-q", "--", ...batch])
  if (!cleaned.ok) return cleaned
  // git lists a nested repository as one folder and won't delete it.
  const folders = untracked.filter((path) => path.endsWith("/"))
  const found = await mapLimited(folders, COUNT_CONCURRENCY, (path) =>
    lstat(join(directory, path)).then(
      () => true,
      () => false,
    ),
  )
  const nested = folders.filter((_, index) => found[index])
  // Restoring a submodule succeeds without touching the files or commit checked out inside it.
  const after = submodules.length > 0 ? await trackedChanges(directory) : []
  if ("ok" in after) return after
  const changed = new Set(after.filter((file) => file.unstaged !== ".").map((file) => file.path))
  const kept = submodules.filter((path) => changed.has(path) && !conflicted.includes(path))
  const stayed = nested.length + kept.length + conflicted.length
  if (stayed === 0) return { ok: true, output: "" }
  const are = (names: string[]) => `${names.join(", ")} ${names.length === 1 ? "is" : "are"} still`
  const reasons = [
    nested.length > 0 && `Git can't discard a nested repository, so ${are(nested)} in place.`,
    kept.length > 0 && `Git can't discard changes inside a submodule, so ${are(kept)} changed.`,
    conflicted.length > 0 &&
      `Git can't discard a file with conflicts, so ${are(conflicted)} changed. Resolve and stage ${conflicted.length === 1 ? "it" : "them"} first.`,
    tracked.length + untracked.length > stayed && "Everything else was discarded.",
  ]
  return { ok: false, output: `error: ${reasons.filter(Boolean).join(" ")}` }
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

// Moves everything under `directory` into a named stash, leaving it at HEAD: staged and unstaged edits and untracked
// files. Ignored files stay. Scoped to the folder, so a folder inside a larger checkout leaves the rest alone.
export async function discardAll(folder: string, message: string): Promise<GitResult> {
  // Stashing deletes the folder itself when everything in it is untracked, so git runs from the top level.
  const directory = await topLevel(folder)
  // Resetting files would leave the operation itself unfinished, so the next commit would still complete it.
  const operation = await operationInProgress(directory)
  if (operation) return { ok: false, output: `Finish or abort the ${operation} first.` }
  const inside = await git(folder, ["rev-parse", "--show-prefix"])
  if (inside.code !== 0) return fail(inside, "Couldn't find the checkout.")
  const prefix = inside.stdout.replace(/\n$/, "")
  const scope = prefix ? `:(top,literal)${prefix}` : "."
  const refuse = (reason: string) => ({ ok: false, output: `error: Nothing was discarded. ${reason}` })
  const conflicted = await conflicts(directory)
  const elsewhere = conflicted.paths.filter((path) => !path.startsWith(prefix))
  if (elsewhere.length > 0)
    return refuse(
      `Resolve the conflicts outside this folder first: git can't stash while ${nameSome(elsewhere)} has any.`,
    )
  const inTheWay = await stashRefusal(directory, prefix)
  if (inTheWay) return refuse(inTheWay)
  // git can't stash nested repositories, so they stay in place and are reported.
  const before = await localChanges(directory, "--", scope)
  const nested = before?.nested ?? []
  // Without a pathspec, git can stash these, but it also logs a reset of HEAD.
  const unscoped = await needsWholeStash(directory, prefix)
  if (unscoped) {
    if (prefix || nested.length > 0) return refuse(unscoped(prefix ? "from a subfolder" : "beside a nested repository"))
    const hidden = await hiddenEditsReason(directory, nameSome)
    if (hidden) return refuse(hidden)
  }
  // Left over from a stash that didn't reapply cleanly. The files keep their conflict markers in the backup.
  if (conflicted.paths.length > 0) {
    const cleared = await conflicted.clear()
    if (cleared.code !== 0) return fail(cleared, "Couldn't clear the conflicts.")
  }
  const held = await holdNewFiles(directory, prefix)
  // Stashing a large untracked tree can take minutes.
  const stashed = await git(
    directory,
    [
      // git undoes the changes by applying a patch, which a setting to reject whitespace errors would stop.
      ...["-c", "apply.whitespace=nowarn", "stash", "push", "--include-untracked", "-m", message],
      ...(unscoped ? [] : ["--", scope, ...exclude(nested)]),
    ],
    undefined,
    DISCARD_TIMEOUT_MS,
  )
  await held.release(stashed.code !== 0)
  // Stash positions are shared with other worktrees, so the stash is found by its unique message.
  const list = await git(directory, ["stash", "list", "--format=%H%x09%gs"])
  const saved = list.stdout
    .split("\n")
    .find((line) => line.endsWith(`: ${message}`))
    ?.split("\t")[0]
  // The session stays in the folder, and its backup is looked up from there.
  if (saved) await mkdir(folder, { recursive: true }).catch(() => undefined)
  // Nested repositories and submodule edits stay where they are; git can't stash them.
  const after = await localChanges(directory, "--", scope)
  // With only staged changes that the files themselves no longer have, git saves them, clears them and then fails.
  const cleared = !!saved && after?.lines.length === 0
  if (stashed.code !== 0 && !cleared) {
    if (!saved && conflicted.paths.length > 0) await conflicted.reinstate()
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
  const { left, uncovered } = after ? leftBehind(before, after) : { left: [], uncovered: [] }
  noteUncovered(directory, uncovered)
  const remaining = [...left, ...(after?.nested ?? [])]
  const note = `\nNo longer ignored, as the change to the ignore rules was discarded too: ${nameSome(uncovered)}`
  return {
    ok: true,
    output: stashed.stdout.trim() + (uncovered.length > 0 ? note : ""),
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
  const top = await topLevel(directory)
  if (await patchLostBytes(top, patch, target === "unstage" ? "staged" : "unstaged"))
    return {
      ok: false,
      output: `error: This file isn't UTF-8 text, so part of it can't be ${target === "discard" ? "discarded" : `${target}d`} safely. ${target[0].toUpperCase()}${target.slice(1)} the whole file instead.`,
    }
  const output = await gitStdin(top, args, patch)
  return output.code === 0 ? { ok: true, output: "" } : fail(output, "git apply failed")
}
