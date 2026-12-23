import { execFile, spawn } from "node:child_process"
import { isAbsolute } from "node:path"
import type { GitResult } from "../rpc/git-types"
import { afterExit } from "./after-exit"
import { GIT_ENV } from "./run"

export const TIMEOUT_MS = 30_000
/** Commits run hooks and signing, and pushes run hooks and an upload, so each gets as long as a folder's own Push. */
export const COMMIT_TIMEOUT_MS = 5 * 60_000
export const MAX_FILES = 25_000
export const MAX_PATCH_BYTES = 4 * 1024 * 1024

// Count the same records in folder status and Git changes, including each
// file inside a new directory. NUL separators keep paths unquoted.
export const WORKING_STATUS = ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"]

export const ENV = { ...GIT_ENV, GIT_OPTIONAL_LOCKS: "0" }

const LISTS_PATHS = new Set(["diff", "log", "show", "stash"])
/**
 * The arguments that run git in `directory`. Loom reads changed paths from the top level, but with `diff.relative` git
 * would leave out those outside a subfolder and shorten the rest. Other commands can run hooks, which would inherit it.
 */
export const commandIn = (directory: string, args: string[]) => {
  const command = args.find((arg, index) => !arg.startsWith("-") && args[index - 1] !== "-c") ?? ""
  return ["-C", directory, ...(LISTS_PATHS.has(command) ? ["-c", "diff.relative=false"] : []), ...args]
}

/** `timedOut` is the limit in milliseconds, set when git was stopped for reaching it. */
type Output = { code: number; stdout: string; stderr: string; timedOut?: number }

export const git = (directory: string, args: string[], signal?: AbortSignal, timeout = TIMEOUT_MS) =>
  new Promise<Output>((resolve) => {
    const child = execFile(
      "git",
      commandIn(directory, args),
      { timeout, maxBuffer: MAX_PATCH_BYTES * 2, signal, env: ENV, windowsHide: true },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : -1) : 0
        // An abort or an oversized output also kills git, but with an error code of its own.
        if (error?.killed && typeof error.code !== "string") return resolve({ code, stdout, stderr, timedOut: timeout })
        resolve({ code, stdout, stderr: stderr || (error && code === -1 ? error.message : "") })
      },
    )
    // execFile only answers once the output closes.
    let stdout = ""
    let stderr = ""
    child.stdout?.on("data", (chunk: string) => (stdout += chunk))
    child.stderr?.on("data", (chunk: string) => (stderr += chunk))
    afterExit(child, (code) => {
      if (code !== null) resolve({ code, stdout, stderr })
    })
  })

const duration = (ms: number) => {
  const [count, unit] = ms >= 60_000 ? [Math.round(ms / 60_000), "minute"] : [Math.round(ms / 1000), "second"]
  return `${count} ${unit}${count === 1 ? "" : "s"}`
}

/** `action` names what git was doing, for the message when it ran out of time. */
export const fail = (output: Output, fallback: string, action = "Git"): GitResult => {
  const text = output.stderr.trim() || output.stdout.trim()
  if (output.timedOut === undefined) return { ok: false, output: text || fallback }
  const late = `error: ${action} timed out after ${duration(output.timedOut)}.`
  return { ok: false, output: text ? `${late}\n${text}` : late }
}

/**
 * The checkout's top level. git reports changed paths relative to it, so a folder inside a larger checkout reads
 * and acts on files from there. Falls back to `directory` when git can't tell, such as outside a repository.
 * Asked every time: after a `git init` in the folder, an earlier answer would discard files in the outer checkout.
 */
export const topLevel = async (directory: string, signal?: AbortSignal) => {
  const output = await git(directory, ["rev-parse", "--show-toplevel"], signal)
  // Without an answer from git, paths meant for the top level could name other files inside the folder.
  if (output.code === -1 && !signal?.aborted) throw new Error(fail(output, "Couldn't find the checkout.").output)
  return output.code === 0 ? output.stdout.trim() : directory
}

/** The first few of `paths`, and how many more there are. */
export const nameSome = (paths: readonly string[]) =>
  paths.slice(0, 3).join(", ") + (paths.length > 3 ? ` and ${paths.length - 3} more` : "")

export const checkPaths = (paths: string[]) =>
  paths.every((path) => path.length > 0 && !path.includes("\0") && !isAbsolute(path) && !path.split("/").includes(".."))

// `git diff --numstat -z`: "added\tdeleted\tpath\0", or "added\tdeleted\t\0old\0new\0" for a rename; "-" for binary.
export const parseNumstat = (output: string) => {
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
// A full or abbreviated commit id, optionally "^" for its parent; anything else is refused before reaching git.
export const REVISION = /^[0-9a-f]{7,40}\^?$/

// A branch name from GitHub, refused when it could be read as an option or a revision expression.
export const BRANCH_NAME = /^(?!-)(?!.*\.\.)[\w./-]+$/

export const FULL_SHA = /^[0-9a-f]{40}$/

export const gitStdin = (
  directory: string,
  args: string[],
  input: string,
  timeout = TIMEOUT_MS,
  variables: Record<string, string> = {},
) =>
  new Promise<Output>((resolve) => {
    const child = spawn("git", commandIn(directory, args), { env: { ...ENV, ...variables }, windowsHide: true })
    let stdout = ""
    let stderr = ""
    let done = false
    const finish = (code: number, timedOut?: number) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr, ...(timedOut !== undefined && { timedOut }) })
    }
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      finish(-1, timeout)
    }, timeout)
    // Decoded as a stream, as a chunk can end inside a character.
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk))
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk))
    child.on("error", (error) => {
      stderr += error.message
      finish(-1)
    })
    // Git can reject an option or an index lock before a large input
    // finishes writing. Wait for its exit and retain the diagnostic.
    let inputError = ""
    child.stdin.on("error", (error) => {
      inputError = error.message
    })
    child.on("close", (code) => {
      if (inputError && !stderr) stderr = inputError
      finish(inputError ? -1 : (code ?? -1))
    })
    child.stdin.end(input)
  })
