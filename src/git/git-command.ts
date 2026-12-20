import { execFile, spawn } from "node:child_process"
import { isAbsolute } from "node:path"
import type { GitResult } from "../rpc/git-types"

export const TIMEOUT_MS = 30_000
export const MAX_FILES = 25_000
export const MAX_PATCH_BYTES = 4 * 1024 * 1024

// Count the same records in folder status and Git changes, including each
// file inside a new directory. NUL separators keep paths unquoted.
export const WORKING_STATUS = ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"]

export const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" }

type Output = { code: number; stdout: string; stderr: string }

export const git = (
  directory: string,
  args: string[],
  signal?: AbortSignal,
  timeout = TIMEOUT_MS,
  env: NodeJS.ProcessEnv = ENV,
) =>
  new Promise<Output>((resolve) => {
    execFile(
      "git",
      ["-C", directory, ...args],
      { timeout, maxBuffer: MAX_PATCH_BYTES * 2, signal, env, windowsHide: true },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : -1) : 0
        resolve({ code, stdout, stderr: stderr || (error && code === -1 ? error.message : "") })
      },
    )
  })

export const fail = (output: Output, fallback: string): GitResult => ({
  ok: false,
  output: output.stderr.trim() || output.stdout.trim() || fallback,
})

const topLevels = new Map<string, string>()
/**
 * The checkout's top level. git reports changed paths relative to it, so a folder inside a larger checkout reads
 * and acts on files from there. Falls back to `directory` when git can't tell, such as outside a repository.
 */
export const topLevel = async (directory: string, signal?: AbortSignal) => {
  const known = topLevels.get(directory)
  if (known) return known
  const output = await git(directory, ["rev-parse", "--show-toplevel"], signal)
  if (output.code !== 0) return directory
  const top = output.stdout.trim()
  topLevels.set(directory, top)
  return top
}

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

export const gitStdin = (directory: string, args: string[], input: string, timeout = TIMEOUT_MS) =>
  new Promise<Output>((resolve) => {
    const child = spawn("git", ["-C", directory, ...args], { env: ENV, windowsHide: true })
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
    }, timeout)
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")))
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")))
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
