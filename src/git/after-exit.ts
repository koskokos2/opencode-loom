import type { ChildProcess } from "node:child_process"

const CHECK_MS = 250
const MAX_CHECKS = 8

/**
 * Calls `finish` when `child` has exited, its output is in, and `close` still hasn't come. A hook can start a program
 * that keeps running with git's output open, and `close` waits for that program. The output stays open and is read on,
 * since closing it would stop the program at its next line.
 */
export function afterExit(child: ChildProcess, finish: (code: number | null, signal: NodeJS.Signals | null) => void) {
  child.on("exit", (code, signal) => {
    // Output can still be on its way after the exit. Two checks without any can't both pass before it's read, however
    // long this process was held up.
    let quiet = 0
    let checks = 0
    const heard = () => (quiet = 0)
    child.stdout?.on("data", heard)
    child.stderr?.on("data", heard)
    const timer = setInterval(() => {
      if (++quiet < 2 && ++checks < MAX_CHECKS) return
      stop()
      finish(code, signal)
    }, CHECK_MS)
    const stop = () => {
      clearInterval(timer)
      child.stdout?.off("data", heard)
      child.stderr?.off("data", heard)
    }
    child.on("close", stop)
  })
}
