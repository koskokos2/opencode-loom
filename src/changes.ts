import { execFile, spawn } from "node:child_process"
import { lstat, open, readFile, stat } from "node:fs/promises"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { imageMime } from "./image-types"
import type {
  BranchCommits,
  ChangedFile,
  Changes,
  CommitResult,
  DiffMode,
  FileDiff,
  FileImage,
  GitResult,
  ImageSide,
} from "./rpc"

const TIMEOUT_MS = 30_000
const MAX_FILES = 25_000
// Untracked files bigger than this get no line count; full-context diffs bigger than this fall back to compact context.
const MAX_COUNT_BYTES = 1024 * 1024
const MAX_FULL_CONTEXT_BYTES = 2 * 1024 * 1024
const MAX_PATCH_BYTES = 4 * 1024 * 1024
// Enough context to include every line of nearly any file, so the panel can expand unchanged stretches locally.
const FULL_CONTEXT = "-U100000"
const COMPACT_CONTEXT = "-U20"
const BATCH = 200
const DISCARD_TIMEOUT_MS = 5 * 60_000
const COUNT_CONCURRENCY = 16
const COUNT_CACHE_MAX = MAX_FILES

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" }

type Output = { code: number; stdout: string; stderr: string }

const git = (directory: string, args: string[], signal?: AbortSignal, timeout = TIMEOUT_MS) =>
  new Promise<Output>((resolve) => {
    execFile(
      "git",
      ["-C", directory, ...args],
      { timeout, maxBuffer: MAX_PATCH_BYTES * 2, signal, env: ENV },
      (error, stdout, stderr) => {
        const code = error
          ? typeof (error as { code?: unknown }).code === "number"
            ? (error as { code: number }).code
            : -1
          : 0
        resolve({ code, stdout: String(stdout), stderr: String(stderr || (error && code === -1 ? error.message : "")) })
      },
    )
  })

const fail = (output: Output, fallback: string): GitResult => ({
  ok: false,
  output: output.stderr.trim() || output.stdout.trim() || fallback,
})

const topLevels = new Map<string, string>()
/**
 * The checkout's top level. git reports changed paths relative to it, so a folder inside a larger checkout reads
 * and acts on files from there. Falls back to `directory` when git can't tell, such as outside a repository.
 */
const topLevel = async (directory: string, signal?: AbortSignal) => {
  const known = topLevels.get(directory)
  if (known) return known
  const output = await git(directory, ["rev-parse", "--show-toplevel"], signal)
  if (output.code !== 0) return directory
  const top = output.stdout.trim()
  topLevels.set(directory, top)
  return top
}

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
    return { ok: false, output: `error: Couldn't inspect incoming paths: ${error}` }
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

const checkPaths = (paths: string[]) =>
  paths.every((path) => path.length > 0 && !isAbsolute(path) && !path.split("/").includes(".."))

// `git diff --numstat -z`: "added\tdeleted\tpath\0", or "added\tdeleted\t\0old\0new\0" for a rename; "-" for binary.
const parseNumstat = (output: string) => {
  const counts = new Map<string, { added: number; deleted: number; binary: boolean }>()
  const parts = output.split("\0")
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]
    if (!part) continue
    const [added, deleted, path] = part.split("\t")
    const target = path === "" ? parts[(index += 2)] : path
    if (!target) continue
    counts.set(target, {
      added: added === "-" ? 0 : Number(added),
      deleted: deleted === "-" ? 0 : Number(deleted),
      binary: added === "-",
    })
  }
  return counts
}

const countCache = new Map<string, { mtimeMs: number; size: number; added: number; binary: boolean }>()
const rememberCount = (path: string, entry: { mtimeMs: number; size: number; added: number; binary: boolean }) => {
  countCache.delete(path)
  if (countCache.size >= COUNT_CACHE_MAX) countCache.delete(countCache.keys().next().value!)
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
  const results = new Array<R>(items.length)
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
      if (!file.binary) file.unstagedAdded = info.added
      if (info.binary) file.binary = true
      if (info.stamp && (file.binary || imageMime(file.path))) file.stamp = `:${info.stamp}`
    }
  }
  const stamped: number[] = []
  for (let i = 0; i < files.length; i++)
    if (files[i].unstaged !== "?" && (files[i].binary || imageMime(files[i].path))) stamped.push(i)
  if (stamped.length > 0) {
    const stamps = await mapLimited(stamped, COUNT_CONCURRENCY, async (fileIndex) => {
      const file = files[fileIndex]
      const info = file.unstaged ? await stat(join(top, file.path)).catch(() => undefined) : undefined
      return `${indexHashes.get(fileIndex) ?? ""}:${info ? `${info.mtimeMs}:${info.size}` : ""}`
    })
    for (let i = 0; i < stamped.length; i++) files[stamped[i]].stamp = stamps[i]
  }
  const result = { ...(branch ? { branch } : {}), files, total, truncated: total > files.length }
  const version = fingerprint(JSON.stringify(result))
  if (since === version)
    return { ...(branch ? { branch } : {}), files: [], total, truncated: result.truncated, version, unchanged: true }
  return { ...result, version }
}

const MAX_COMMITS = 100
// A full or abbreviated commit id, optionally "^" for its parent; anything else is refused before reaching git.
const REVISION = /^[0-9a-f]{7,40}\^?$/

// A branch name from GitHub, refused when it could be read as an option or a revision expression.
const BRANCH_NAME = /^(?!-)(?!.*\.\.)[\w./-]+$/

// The branch this one is compared with: a preferred base (a PR's target branch) when it exists, else the remote's
// default branch, else a conventional main branch that exists.
async function baseRef(directory: string, signal?: AbortSignal, preferred?: string) {
  const remoteHead = await git(directory, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], signal)
  const wanted = preferred && BRANCH_NAME.test(preferred) ? [`origin/${preferred}`, preferred] : []
  const candidates = [
    ...wanted,
    remoteHead.code === 0 ? remoteHead.stdout.trim() : "",
    "origin/main",
    "origin/master",
    "main",
    "master",
  ]
  for (const candidate of candidates.filter(Boolean)) {
    const exists = await git(directory, ["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`], signal)
    if (exists.code === 0) return candidate
  }
}

const sumCounts = (counts: Map<string, { added: number; deleted: number }>) =>
  [...counts.values()].reduce(
    (sum, value) => ({ added: sum.added + value.added, deleted: sum.deleted + value.deleted }),
    {
      added: 0,
      deleted: 0,
    },
  )

const FULL_SHA = /^[0-9a-f]{40}$/
const REMOTE_NAME = /^[A-Za-z0-9][\w.-]*$/
const FETCH_TIMEOUT_MS = 5 * 60_000
// Another fetch or pull in the same repository holds a ref lock; it's usually done within a second or two.
const REF_LOCKED = /cannot lock ref|unable to update local ref|Unable to create '[^']*\.lock'/i
const LOCK_RETRIES = 2
const LOCK_RETRY_MS = 1_500

const hasCommit = async (directory: string, sha: string | undefined, signal?: AbortSignal) =>
  !!sha && FULL_SHA.test(sha) && (await git(directory, ["cat-file", "-e", `${sha}^{commit}`], signal)).code === 0

const fetchRemote = async (directory: string, remote: string, refspec: string) => {
  for (let attempt = 0; ; attempt++) {
    const fetched = await git(
      directory,
      ["fetch", "--quiet", "--no-tags", remote, refspec],
      undefined,
      FETCH_TIMEOUT_MS,
    )
    if (fetched.code === 0 || attempt >= LOCK_RETRIES || !REF_LOCKED.test(fetched.stderr)) return fetched
    await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS))
  }
}

type PrFetchResult = { ok: true; head: string } | { ok: false; output: string }
const prFetches = new Map<string, Promise<PrFetchResult>>()

/**
 * Makes a pull request's current head commit, and its base branch tip on GitHub, available locally without checking
 * anything out, and returns that head. GitHub keeps every PR's head at `refs/pull/<number>/head` on the base repo, forks
 * included. The head is fetched without a local ref, so nothing is added to the user's branches; if git later prunes
 * it, the next call fetches again. When GitHub can't be reached, `headSha` is returned if it's already here.
 */
export function fetchPullRequest(
  directory: string,
  input: { number: number; headSha?: string; base?: string; baseSha?: string; remote?: string },
): Promise<PrFetchResult> {
  // Requests for the same PR share one run, which no single caller can cancel: two fetches at once would contend for
  // the same ref locks.
  const key = JSON.stringify([directory, input.number, input.headSha, input.base, input.baseSha, input.remote])
  const running = prFetches.get(key)
  if (running) return running
  const task = fetchPullRequestOnce(directory, input).finally(() => prFetches.delete(key))
  prFetches.set(key, task)
  return task
}

async function fetchPullRequestOnce(
  directory: string,
  input: { number: number; headSha?: string; base?: string; baseSha?: string; remote?: string },
): Promise<PrFetchResult> {
  const { number, headSha, base, baseSha, remote = "origin" } = input
  if (!Number.isInteger(number) || number <= 0) return { ok: false, output: "Invalid pull request" }
  if (!REMOTE_NAME.test(remote)) return { ok: false, output: "Invalid remote" }
  const ref = `refs/pull/${number}/head`
  const listed = await git(directory, ["ls-remote", remote, ref])
  const listedHead = listed.code === 0 ? listed.stdout.split(/\s/, 1)[0] : ""
  if (!FULL_SHA.test(listedHead)) {
    if (headSha && (await hasCommit(directory, headSha))) return { ok: true, head: headSha }
    return {
      ok: false,
      output: listed.code === 0 ? `${remote} has no ${ref}` : listed.stderr.trim() || "git ls-remote failed",
    }
  }
  const head = listedHead
  if (!(await hasCommit(directory, head))) {
    const fetched = await fetchRemote(directory, remote, ref)
    if (fetched.code !== 0) return { ok: false, output: fetched.stderr.trim() || "git fetch failed" }
    if (!(await hasCommit(directory, head))) return { ok: false, output: `Couldn't fetch ${head} from ${ref}` }
  }
  // A missing or protected base only costs measuring from GitHub's exact base commit, so its failure is ignored.
  if (baseSha && base && BRANCH_NAME.test(base) && !(await hasCommit(directory, baseSha)))
    await fetchRemote(directory, remote, `+refs/heads/${base}:refs/remotes/${remote}/${base}`)
  return { ok: true, head }
}

// Commits on this branch (or on `head`, a commit that needn't be checked out) that its base doesn't have, newest
// first. Merge commits are left out: their changes already arrive through the commits they merge.
export async function branchCommits(
  directory: string,
  signal?: AbortSignal,
  preferredBase?: string,
  baseSha?: string,
  headSha?: string,
): Promise<BranchCommits> {
  if (headSha !== undefined && !FULL_SHA.test(headSha)) throw new Error("Invalid revision")
  const head = headSha ?? "HEAD"
  const base = await baseRef(directory, signal, preferredBase)
  if (!base) return { commits: [], added: 0, deleted: 0 }
  // GitHub's PR diff starts at the merge base with its own tip of the base branch; measuring from that commit, when
  // it's present locally, makes "all commits" match the PR even if the local base ref is behind.
  const githubBase = (await hasCommit(directory, baseSha, signal)) ? baseSha : undefined
  const mergeBase = await git(directory, ["merge-base", githubBase ?? base, head], signal)
  if (mergeBase.code !== 0) return { base, commits: [], added: 0, deleted: 0 }
  const from = mergeBase.stdout.trim()
  const [tip, log, total] = await Promise.all([
    git(directory, ["rev-parse", head], signal),
    git(
      directory,
      [
        "log",
        "--no-merges",
        "--no-color",
        "-z",
        `--max-count=${MAX_COMMITS}`,
        "--format=%x01%H%x1f%ct%x1f%s",
        "--numstat",
        `${githubBase ?? base}..${head}`,
      ],
      signal,
    ),
    git(directory, ["diff", "--numstat", "-z", "--no-ext-diff", "-M", from, head], signal),
  ])
  if (log.code !== 0) throw new Error(log.stderr.trim() || "git log failed")
  const commits = log.stdout
    .split("\x01")
    .filter(Boolean)
    .map((entry) => {
      const [header, ...rest] = entry.split("\n")
      const [sha, seconds = "", ...subjectParts] = header.split("\x1f")
      const { added, deleted } = sumCounts(parseNumstat(rest.join("\n").replace(/^\0+/, "")))
      const time = Number(seconds) * 1000
      return {
        sha,
        subject: subjectParts.join("\x1f").replace(/\0/g, ""),
        added,
        deleted,
        ...(Number.isFinite(time) && time > 0 ? { time } : {}),
      }
    })
  return {
    base,
    from,
    head: tip.stdout.trim(),
    ...(githubBase ? { baseSha: githubBase } : {}),
    commits,
    ...sumCounts(parseNumstat(total.stdout)),
  }
}

// Files changed between two commits, in the working-copy shape with the change carried in the staged fields.
export async function rangeFiles(
  directory: string,
  from: string,
  to: string,
  signal?: AbortSignal,
): Promise<{ files: ChangedFile[]; total: number }> {
  if (!REVISION.test(from) || !REVISION.test(to)) throw new Error("Invalid revision")
  const [status, numstat] = await Promise.all([
    git(directory, ["diff", "--name-status", "-z", "--no-ext-diff", "-M", from, to], signal),
    git(directory, ["diff", "--numstat", "-z", "--no-ext-diff", "-M", from, to], signal),
  ])
  if (status.code !== 0) throw new Error(status.stderr.trim() || "git diff failed")
  const counts = parseNumstat(numstat.stdout)
  const files: ChangedFile[] = []
  let total = 0
  const parts = status.stdout.split("\0")
  for (let index = 0; index < parts.length; index++) {
    const letter = parts[index]?.[0]
    if (!letter) continue
    const renamed = letter === "R" || letter === "C"
    const oldPath = renamed ? parts[++index] : undefined
    const path = parts[++index]
    if (!path) continue
    if (++total > MAX_FILES) continue
    const count = counts.get(path)
    files.push({
      path,
      ...(oldPath ? { oldPath } : {}),
      staged: letter,
      stagedAdded: count?.added ?? 0,
      stagedDeleted: count?.deleted ?? 0,
      unstagedAdded: 0,
      unstagedDeleted: 0,
      binary: !!count?.binary,
    })
  }
  const lfs = await lfsTracked(await topLevel(directory, signal), files)
  for (const file of files) {
    if (!lfs.has(file.path)) continue
    file.binary = true
    file.stagedAdded = file.stagedDeleted = 0
  }
  return { files, total }
}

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

const LFS_PATCH_MAX = 4096
const LFS_LINE =
  /^[ +-](version https:\/\/git-lfs\.github\.com\/spec\/v1|oid sha256:[0-9a-f]{64}|size \d+|ext-\d+-\S+ sha256:[0-9a-f]{64})$/

// Every line in every hunk must belong to a pointer, so a text file that merely quotes one keeps its diff.
const isLfsPatch = (patch: string) => {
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
      { timeout: TIMEOUT_MS, maxBuffer: MAX_IMAGE_BYTES + 1, signal, env: ENV, encoding: "buffer" },
      (error, stdout) => resolve(error ? undefined : stdout),
    )
  })

const LFS_VERSION = "version https://git-lfs.github.com/spec/v1"
const LFS_POINTER_MAX = 1024
const MAX_IMAGE_BYTES = 8 * 1024 * 1024

const parsePointer = (bytes: Buffer) => {
  const text = bytes.toString("latin1")
  if (!text.startsWith(LFS_VERSION)) return undefined
  const oid = /^oid sha256:([0-9a-f]{64})$/m.exec(text)?.[1]
  const size = Number(/^size (\d+)$/m.exec(text)?.[1] ?? NaN)
  return oid && Number.isFinite(size) ? { oid, size } : undefined
}

/** A side's size, reading through a Git LFS pointer to the size of the file it stands for. */
const sideInfo = async (directory: string, source: Source, signal?: AbortSignal) => {
  const side = await resolveSource(directory, source, signal)
  if (!side) return undefined
  if (side.size > LFS_POINTER_MAX) return { size: side.size, lfs: false }
  const bytes = await side.read()
  const pointer = bytes && parsePointer(bytes)
  return pointer ? { size: pointer.size, lfs: true } : { size: side.size, lfs: false }
}

const isLfsPath = async (directory: string, path: string, signal?: AbortSignal) => {
  const output = await git(directory, ["check-attr", "filter", "--", path], signal)
  return output.code === 0 && /: filter: lfs$/m.test(output.stdout)
}

/** Paths of `files` that Git LFS tracks. Repositories git-lfs hasn't set up skip the lookup, which runs every poll. */
const lfsTracked = async (directory: string, files: readonly ChangedFile[]) => {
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

const lfsObjectDirs = new Map<string, Promise<string | undefined>>()
const lfsObjects = (directory: string) => {
  let dir = lfsObjectDirs.get(directory)
  if (!dir) {
    dir = Promise.all([
      git(directory, ["rev-parse", "--git-common-dir"]),
      git(directory, ["config", "--get", "lfs.storage"]),
    ]).then(([common, storage]) => {
      if (common.code !== 0) return undefined
      const gitDir = resolve(directory, common.stdout.trim())
      // git-lfs reads a relative lfs.storage against the git directory.
      const custom = storage.code === 0 ? storage.stdout.trim() : ""
      return join(custom ? resolve(gitDir, custom) : join(gitDir, "lfs"), "objects")
    })
    lfsObjectDirs.set(directory, dir)
  }
  return dir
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

const batched = async (directory: string, paths: string[], build: (batch: string[]) => string[]) => {
  for (let index = 0; index < paths.length; index += BATCH) {
    const output = await git(directory, build(paths.slice(index, index + BATCH)))
    if (output.code !== 0) return fail(output, "git failed")
  }
  return { ok: true, output: "" }
}

export async function stage(directory: string, paths: string[]): Promise<GitResult> {
  if (paths.length === 0) return { ok: true, output: "" }
  if (!checkPaths(paths)) return { ok: false, output: "Invalid path" }
  return batched(await topLevel(directory), paths, (batch) => ["add", "-A", "--", ...batch])
}

export async function unstage(folder: string, paths: string[]): Promise<GitResult> {
  if (paths.length === 0) return { ok: true, output: "" }
  if (!checkPaths(paths)) return { ok: false, output: "Invalid path" }
  const directory = await topLevel(folder)
  const head = await git(directory, ["rev-parse", "--verify", "--quiet", "HEAD"])
  return batched(directory, paths, (batch) =>
    head.code === 0 ? ["restore", "--staged", "--", ...batch] : ["rm", "--cached", "-r", "-q", "--", ...batch],
  )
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

const gitStdin = (directory: string, args: string[], input: string) =>
  new Promise<Output>((resolve) => {
    const child = spawn("git", ["-C", directory, ...args], { env: ENV })
    let stdout = ""
    let stderr = ""
    let done = false
    const finish = (code: number) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    }
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      finish(-1)
    }, TIMEOUT_MS)
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")))
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
    child.on("error", (error) => {
      stderr += error.message
      finish(-1)
    })
    child.on("close", (code) => finish(code ?? -1))
    child.stdin.end(input)
  })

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

/**
 * The `git` arguments that push the current branch. A branch tracking a differently named branch (as `gh pr checkout
 * --branch` sets up for a PR from a fork) pushes to that branch: git's default `simple` mode refuses the name mismatch.
 * An explicit push.default other than `simple`, or a separate push remote, keeps git's own choice.
 */
export async function pushArgs(directory: string): Promise<string[]> {
  const plain = ["push"]
  const branch = (await git(directory, ["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim()
  if (!branch) return plain
  const read = async (key: string) => (await git(directory, ["config", "--get", key])).stdout.trim() || undefined
  const [remote, merge, pushRemote, pushDefaultRemote, pushDefault] = await Promise.all([
    read(`branch.${branch}.remote`),
    read(`branch.${branch}.merge`),
    read(`branch.${branch}.pushRemote`),
    read("remote.pushDefault"),
    read("push.default"),
  ])
  if (!remote || remote === "." || !merge?.startsWith("refs/heads/")) return plain
  if (merge === `refs/heads/${branch}`) return plain
  if ((pushRemote ?? pushDefaultRemote ?? remote) !== remote) return plain
  if (pushDefault && pushDefault !== "simple") return plain
  return ["-c", "push.default=upstream", "push"]
}

export async function commitChanges(directory: string, message: string, push = false): Promise<CommitResult> {
  const trimmed = message.trim()
  if (!trimmed) return { ok: false, committed: false, pushed: false, output: "Commit message is required" }
  const committed = await git(directory, ["commit", "-m", trimmed])
  if (committed.code !== 0) {
    const info = fail(committed, "git commit failed")
    return { ok: false, committed: false, pushed: false, output: info.output }
  }
  if (!push) return { ok: true, committed: true, pushed: false, output: "" }
  const pushed = await git(directory, await pushArgs(directory))
  if (pushed.code !== 0) {
    const info = fail(pushed, "git push failed")
    return { ok: false, committed: true, pushed: false, output: info.output }
  }
  return { ok: true, committed: true, pushed: true, output: "" }
}

const DRAFT_DIFF_CHARS = 16_000

/** Collects staged (or working-copy) diff context and recent commit subjects for AI commit message drafting. */
export async function commitPromptContext(directory: string, signal?: AbortSignal) {
  const [recent, stagedStat, stagedDiff] = await Promise.all([
    git(directory, ["log", "-n", "5", "--format=%s"], signal),
    git(directory, ["diff", "--cached", "--stat", "--no-color"], signal),
    git(directory, ["diff", "--cached", "--no-color", "--no-ext-diff", "-U3"], signal),
  ])
  if (stagedStat.stdout.trim() || stagedDiff.stdout.trim()) {
    return {
      scope: "staged" as const,
      recent: recent.code === 0 ? recent.stdout.trim() : "",
      stat: stagedStat.stdout.trim(),
      diff: stagedDiff.stdout.slice(0, DRAFT_DIFF_CHARS),
    }
  }
  const [workStat, workDiff, untracked] = await Promise.all([
    git(directory, ["diff", "--stat", "--no-color"], signal),
    git(directory, ["diff", "--no-color", "--no-ext-diff", "-U3"], signal),
    git(directory, ["ls-files", "--others", "--exclude-standard"], signal),
  ])
  const extraFiles = untracked.stdout
    .split("\n")
    .filter(Boolean)
    .slice(0, 40)
    .map((path) => `new file: ${path}`)
    .join("\n")
  const stat = [workStat.stdout.trim(), extraFiles].filter(Boolean).join("\n")
  if (!stat && !workDiff.stdout.trim()) return undefined
  return {
    scope: "working" as const,
    recent: recent.code === 0 ? recent.stdout.trim() : "",
    stat,
    diff: workDiff.stdout.slice(0, DRAFT_DIFF_CHARS),
  }
}
