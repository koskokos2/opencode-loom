import { readFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import type { RepoHealth, RepoHealthIssue } from "../rpc/git-types"
import { commonDir } from "./fetch"
import { capture } from "./run"

// Each repository's health is read at most once per period, or sooner once a git run printed a new performance
// warning. Warnings count for a day, so every check in that time, from any window, still reports them. A check whose
// reads failed reports nothing and is retried after a short wait, rather than passing for a healthy repo.
// The thresholds follow `git gc --auto`: loose objects above gc.auto, or pack files above gc.autoPackLimit.
export const HEALTH_PERIOD_MS = 60 * 60_000
export const HEALTH_RETRY_MS = 5 * 60_000
const HEALTH_WARNING_TTL_MS = 24 * 60 * 60_000
const DEFAULT_GC_AUTO = 6700
const DEFAULT_GC_AUTO_PACK_LIMIT = 50
const MAX_HEALTH_WARNINGS = 10
const MAX_GC_LOG_CHARS = 2_000
// Git's "Auto packing the repository" notice is left out: it means git is already doing the housekeeping.
const PERFORMANCE_WARNING =
  /too many unreachable loose objects|last gc run reported|inexact rename detection was skipped|(diff|merge)\.renameLimit|seconds to enumerate untracked files|seconds to compute the branch ahead\/behind/i
export const lastHealth = new Map<string, number>()
export const healthRetryAt = new Map<string, number>()
export const checkingHealth = new Set<string>()
export const healthWarnings = new Map<string, { lines: { text: string; at: number }[]; pending: boolean }>()

const currentWarnings = (repo: string) => {
  const entry = healthWarnings.get(repo)
  if (!entry) return []
  const since = Date.now() - HEALTH_WARNING_TTL_MS
  entry.lines = entry.lines.filter((line) => line.at >= since)
  if (entry.lines.length === 0 && !entry.pending) healthWarnings.delete(repo)
  return entry.lines.map((line) => line.text)
}

export const noteWarnings = async (directory: string, output: string) => {
  const lines = output
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter((line) => PERFORMANCE_WARNING.test(line))
  if (lines.length === 0) return
  const repo = await commonDir(directory)
  if (!repo) return
  const entry = healthWarnings.get(repo) ?? { lines: [], pending: false }
  const now = Date.now()
  for (const text of lines) {
    const known = entry.lines.find((line) => line.text === text)
    if (known) known.at = now
    else {
      entry.lines.push({ text, at: now })
      entry.pending = true
    }
  }
  entry.lines = entry.lines.slice(-MAX_HEALTH_WARNINGS)
  healthWarnings.set(repo, entry)
}

const lineCount = (text: string | undefined) => text?.split("\n").filter(Boolean).length ?? 0
const positiveInt = (text: string | undefined, fallback: number) => {
  const value = Number(text?.trim())
  return Number.isInteger(value) && value > 0 ? value : fallback
}

export const readRepoHealth = async (
  repo: string,
  directory: string,
  limits: { branches: number; stashes: number },
): Promise<RepoHealth | undefined> => {
  const [branches, stashes, objects, gcAuto, packLimit, worktrees, gcLog, scheduled] = await Promise.all([
    capture(directory, ["for-each-ref", "--format=x", "refs/heads"]),
    capture(directory, ["stash", "list", "--format=%gd"]),
    capture(directory, ["count-objects", "-v"]),
    capture(directory, ["config", "--type=int", "--get", "gc.auto"]),
    capture(directory, ["config", "--type=int", "--get", "gc.autoPackLimit"]),
    capture(directory, ["worktree", "list", "--porcelain"]),
    readFile(join(repo, "gc.log"), "utf8").then(
      (text) => text.trim(),
      () => "",
    ),
    capture(directory, ["config", "--global", "--get-all", "maintenance.repo"]),
  ])
  if (branches === undefined || stashes === undefined || objects === undefined) return undefined
  const warnings = currentWarnings(repo)
  const pending = healthWarnings.get(repo)
  if (pending) pending.pending = false
  const counts: Partial<Record<string, number>> = Object.fromEntries(
    objects.split("\n").flatMap((line) => {
      const [key, value] = line.split(": ")
      return key && value ? [[key, Number(value)]] : []
    }),
  )
  const main = /^worktree (.+)$/m.exec(worktrees ?? "")?.[1]
  const name = basename(main ?? (basename(repo) === ".git" ? dirname(repo) : repo))
  const prunable = (worktrees ?? "").split("\n").filter((line) => line.startsWith("prunable")).length
  const registered = !!main && (scheduled ?? "").split("\n").includes(main)

  const issues: RepoHealthIssue[] = []
  const branchCount = lineCount(branches)
  const stashCount = lineCount(stashes)
  if (branchCount > limits.branches) issues.push({ kind: "branches", count: branchCount })
  if (stashCount > limits.stashes) issues.push({ kind: "stashes", count: stashCount })
  const looseObjects = counts.count ?? 0
  const packs = counts.packs ?? 0
  if (looseObjects > positiveInt(gcAuto, DEFAULT_GC_AUTO)) issues.push({ kind: "looseObjects", count: looseObjects })
  if (packs > positiveInt(packLimit, DEFAULT_GC_AUTO_PACK_LIMIT)) issues.push({ kind: "packs", count: packs })
  if (gcLog) issues.push({ kind: "gcFailed" })
  if (warnings.length > 0) issues.push({ kind: "warnings", count: warnings.length })

  const details = [
    `Repository: ${main ?? repo}`,
    `Local branches: ${branchCount} (Loom suggests cleanup above ${limits.branches})`,
    `Stashes: ${stashCount} (Loom suggests cleanup above ${limits.stashes})`,
    `Worktrees git can prune: ${prunable}`,
    `Scheduled maintenance (git maintenance start): ${registered ? "registered" : "not registered"}`,
    `\n$ git count-objects -v\n${objects.trim()}`,
    gcLog ? `\n.git/gc.log, left by a failed background gc:\n${gcLog.slice(0, MAX_GC_LOG_CHARS)}` : "",
    warnings.length > 0 ? `\nPerformance warnings git printed during Loom's git runs:\n${warnings.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n")
  return { repo, directory, name, issues, details }
}
