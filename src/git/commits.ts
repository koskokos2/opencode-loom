import type { BranchCommits, ChangedFile, CommitResult } from "../rpc/git-types"
import {
  BRANCH_NAME,
  COMMIT_TIMEOUT_MS,
  fail,
  FULL_SHA,
  git,
  MAX_FILES,
  parseNumstat,
  REVISION,
  topLevel,
} from "./git-command"
import { keepFetchHead } from "./fetch-head"
import { lfsTracked } from "./lfs"
import { defaultBranchPush, pushConfig } from "./push-target"

const MAX_COMMITS = 100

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
const REMOTE_NAME = /^[A-Za-z0-9][\w.-]*$/
const FETCH_TIMEOUT_MS = 5 * 60_000
// Another fetch or pull in the same repository holds a ref lock; it's usually done within a second or two.
const REF_LOCKED = /cannot lock ref|unable to update local ref|Unable to create '[^']*\.lock'/i
const LOCK_RETRIES = 2
const LOCK_RETRY_MS = 1_500
// git then fetches none of the refs it was asked for.
const REF_MISSING = /couldn't find remote ref/i

const hasCommit = async (directory: string, sha: string | undefined, signal?: AbortSignal) =>
  !!sha && FULL_SHA.test(sha) && (await git(directory, ["cat-file", "-e", `${sha}^{commit}`], signal)).code === 0

const fetchRemote = async (directory: string, remote: string, ...refspecs: string[]) => {
  const keep = await keepFetchHead(directory)
  for (let attempt = 0; ; attempt++) {
    const fetched = await git(
      directory,
      ["fetch", "--quiet", "--no-tags", ...keep, remote, ...refspecs],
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
 * Makes a pull request's head commit, and its base branch tip on GitHub, available locally without checking anything
 * out, and returns that head. `headSha` is the head GitHub last reported: it's returned as soon as it's here, without
 * contacting the remote when it already is. Without it, or once a force push has replaced it, the remote is asked for
 * the current head. GitHub keeps every PR's head at `refs/pull/<number>/head` on the base repo, forks included. The
 * head is fetched without a local ref, so nothing is added to the user's branches; if git later prunes it, the next
 * call fetches again.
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
  const missingBase = async () =>
    baseSha && base && BRANCH_NAME.test(base) && !(await hasCommit(directory, baseSha))
      ? [`+refs/heads/${base}:refs/remotes/${remote}/${base}`]
      : []
  // A missing or protected base only costs measuring from GitHub's exact base commit, so its failure is ignored.
  const fetchBase = async () => {
    const refspecs = await missingBase()
    if (refspecs.length > 0) await fetchRemote(directory, remote, ...refspecs)
  }
  if (headSha && FULL_SHA.test(headSha)) {
    if (await hasCommit(directory, headSha)) {
      await fetchBase()
      return { ok: true, head: headSha }
    }
    // Every connection to the remote can take seconds, so one brings both commits.
    const fetched = await fetchRemote(directory, remote, ref, ...(await missingBase()))
    if (await hasCommit(directory, headSha)) return { ok: true, head: headSha }
    if (fetched.code !== 0 && !REF_MISSING.test(fetched.stderr))
      return { ok: false, output: fetched.stderr.trim() || "git fetch failed" }
  }
  const listed = await git(directory, ["ls-remote", remote, ref])
  const listedHead = listed.code === 0 ? listed.stdout.split(/\s/, 1)[0] : ""
  if (!FULL_SHA.test(listedHead))
    return {
      ok: false,
      output: listed.code === 0 ? `${remote} has no ${ref}` : listed.stderr.trim() || "git ls-remote failed",
    }
  const head = listedHead
  if (!(await hasCommit(directory, head))) {
    const fetched = await fetchRemote(directory, remote, ref)
    if (fetched.code !== 0) return { ok: false, output: fetched.stderr.trim() || "git fetch failed" }
    if (!(await hasCommit(directory, head))) return { ok: false, output: `Couldn't fetch ${head} from ${ref}` }
  }
  await fetchBase()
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
        "--no-show-signature",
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

/**
 * The `git` arguments that push the current branch. A branch tracking a differently named branch (as `gh pr checkout
 * --branch` sets up for a PR from a fork) pushes to that branch: git's default `simple` mode refuses the name mismatch.
 * An explicit push.default other than `simple`, or a separate push remote, keeps git's own choice.
 */
export async function pushArgs(directory: string): Promise<string[]> {
  const plain = ["push"]
  const config = await pushConfig(directory)
  if (!config || config.target === config.branch || config.pushRemote !== config.remote) return plain
  if (config.mode && config.mode !== "simple") return plain
  return ["-c", "push.default=upstream", "push"]
}

export async function commitChanges(
  directory: string,
  message: string,
  push = false,
  timeout = COMMIT_TIMEOUT_MS,
): Promise<CommitResult> {
  const trimmed = message.trim()
  if (!trimmed) return { ok: false, committed: false, pushed: false, output: "Commit message is required" }
  const refused = push && (await defaultBranchPush(directory, "Nothing was committed or pushed"))
  if (refused) return { ok: false, committed: false, pushed: false, output: refused }
  const revision = async (name: string) =>
    (await git(directory, ["rev-parse", "--verify", "--quiet", name])).stdout.trim()
  const head = await revision("HEAD")
  const committed = await git(directory, ["commit", "-m", trimmed], undefined, timeout)
  // A post-commit hook can run out of time after git has already made the commit.
  const made =
    committed.timedOut !== undefined && (await revision("HEAD")) !== head && (await revision("HEAD^")) === head
  if (committed.code !== 0 && !made) {
    const info = fail(committed, "git commit failed", "The commit")
    return { ok: false, committed: false, pushed: false, output: info.output }
  }
  if (!push) return { ok: true, committed: true, pushed: false, output: "" }
  const pushed = await git(directory, await pushArgs(directory), undefined, timeout)
  if (pushed.code !== 0) {
    const info = fail(pushed, "git push failed", "The push")
    return { ok: false, committed: true, pushed: false, output: info.output }
  }
  return { ok: true, committed: true, pushed: true, output: "" }
}

const DRAFT_DIFF_CHARS = 16_000

/** Collects staged (or working-copy) diff context and recent commit subjects for AI commit message drafting. */
export async function commitPromptContext(
  directory: string,
  signal?: AbortSignal,
  snapshot?: { head: string; tree: string },
) {
  const staged = snapshot ? [snapshot.head, snapshot.tree] : ["--cached"]
  const [recent, stagedStat, stagedDiff] = await Promise.all([
    git(directory, ["log", "--no-show-signature", "-n", "5", "--format=%s", snapshot?.head ?? "HEAD"], signal),
    git(directory, ["diff", ...staged, "--stat", "--no-color"], signal),
    git(directory, ["diff", ...staged, "--no-color", "--no-ext-diff", "-U3"], signal),
  ])
  if (stagedStat.stdout.trim() || stagedDiff.stdout.trim()) {
    return {
      scope: "staged" as const,
      recent: recent.code === 0 ? recent.stdout.trim() : "",
      stat: stagedStat.stdout.trim(),
      diff: stagedDiff.stdout.slice(0, DRAFT_DIFF_CHARS),
    }
  }
  if (snapshot) return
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
