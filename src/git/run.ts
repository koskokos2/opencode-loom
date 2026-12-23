import { execFile } from "node:child_process"
import { accessSync, constants, statSync } from "node:fs"
import { delimiter, resolve as resolvePath } from "node:path"
import type { GitInfo } from "../rpc/git-types"

export const STATUS_TIMEOUT_MS = 10_000
export const NETWORK_TIMEOUT_MS = 5 * 60_000

// Never let git wait for a password prompt nobody can answer. Loom recognizes some of git's messages, so they stay in
// English. LC_ALL=C would do that too, but hooks inherit it and would lose the user's UTF-8 locale.
export const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_MESSAGES: "C", LANGUAGE: "en" }

const findGitExecutable = () => {
  const windows = process.platform === "win32"
  const search = (process.env.PATH ?? (windows ? "" : "/usr/bin:/bin")).split(delimiter)
  if (windows) search.unshift(process.cwd())
  for (const folder of search) {
    for (const name of windows ? ["git.com", "git.exe"] : ["git"]) {
      const executable = resolvePath(windows ? folder.replace(/^"(.*)"$/, "$1") : folder, name)
      try {
        if (!statSync(executable, { throwIfNoEntry: false })?.isFile()) continue
        accessSync(executable, windows ? constants.F_OK : constants.X_OK)
        return executable
      } catch {
        // An inaccessible PATH entry does not prevent using a later one.
      }
    }
  }
}
const gitExecutable = findGitExecutable()

export const runGitRead = (args: string[], signal?: AbortSignal, diagnostic = false) =>
  new Promise<{ code?: number; stdout: string; stderr: string }>((resolve) => {
    execFile(
      gitExecutable ?? "git",
      args,
      {
        timeout: STATUS_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        signal,
        env: diagnostic ? { ...GIT_ENV, LC_ALL: "C" } : GIT_ENV,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : undefined) : 0
        resolve({ code, stdout, stderr })
      },
    )
  })

export const capture = async (directory: string, args: string[], signal?: AbortSignal) => {
  const result = await runGitRead(["-C", directory, ...args], signal)
  if (result.code === 0) return result.stdout
}

export const NO_FSMONITOR = /not supported on this platform|['"]fsmonitor--daemon['"] is not a git command/i
export const readGitInfo = async (signal: AbortSignal): Promise<GitInfo> => {
  const { code, stdout } = await runGitRead(["version", "--build-options"], signal, true)
  if (code !== 0) return {}
  const version = stdout
    .split("\n")[0]
    ?.trim()
    .replace(/^git version /i, "")
  if (!version) return {}
  const info = { version, ...(gitExecutable ? { executable: gitExecutable } : {}) }
  if (/^feature: fsmonitor--daemon\s*$/m.test(stdout)) return { ...info, watcherSupported: true }
  // Older Git releases did not list this build feature; only supported builds expose daemon options.
  const help = await runGitRead(["fsmonitor--daemon", "-h"], signal, true)
  if (help.code === 129) return { ...info, watcherSupported: /--ipc-threads\b/.test(help.stdout + help.stderr) }
  if (NO_FSMONITOR.test(help.stderr)) return { ...info, watcherSupported: false }
  return info
}

/** Whether git failed because there's no repository, or a worktree's is gone, which git 2.56 words differently. */
export const noRepository = (stderr: string) =>
  /not a git repository|gitfile does not point to a valid repository/i.test(stderr)
