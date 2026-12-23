import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

type TraceEvent = { event?: string; sid?: string; child_id?: number; hook_name?: string; code?: number }

const parse = (line: string): TraceEvent => {
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- git writes one JSON object per line
    return JSON.parse(line) as TraceEvent
  } catch {
    return {}
  }
}

/** Whether git's event trace records a run of the hook `name` that failed. */
export const hookFailed = (trace: string, name: string) => {
  const started = new Set<string>()
  for (const line of trace.split("\n")) {
    const { event, sid, child_id, hook_name, code } = parse(line)
    const child = `${sid} ${child_id}`
    if (event === "child_start" && hook_name === name) started.add(child)
    if (event === "child_exit" && code !== 0 && started.has(child)) return true
  }
  return false
}

/**
 * Runs `task` with variables that make every git below it record what it starts, then tells which hooks failed. A
 * program like `gh` reports the failure of a git command without saying whether git or a hook caused it.
 */
export async function withHookTrace<T>(task: (variables: Record<string, string>) => Promise<T>) {
  const folder = await mkdtemp(join(tmpdir(), "loom-trace-"))
  const file = join(folder, "events")
  try {
    const result = await task({ GIT_TRACE2_EVENT: file })
    const trace = await readFile(file, "utf8").catch(() => "")
    return { result, failed: (name: string) => hookFailed(trace, name) }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
