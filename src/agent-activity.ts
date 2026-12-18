import { changedLines, overlaps, targets, type Edit } from "./gui/sidebar/edits"
export { formatElapsed, relativeTime, RELATIVE_TIME_TICK_MS } from "./gui/format"

type Run = {
  at: number
  model?: string
  last?: string
  failed?: string
  failures: number
  tests: { at: number; ok: boolean }[]
  files: { at: number; path: string }[]
  tasks: string[]
  tokens?: number
  cost?: number
}
function report(run: Run, paths: string[], at: number) {
  const latest = new Set(paths)
  run.files = [
    ...run.files.filter((file) => !latest.has(file.path)),
    ...Array.from(latest, (path) => ({ path, at })),
  ].slice(-200)
}
type Call = {
  root: string
  name: string
  directory: string
  paths: string[]
  tasks?: string[]
  test?: boolean
}
export type Collision = ReturnType<typeof overlaps>[number]
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)
const amount = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0
function remember<T>(map: Map<string, T>, key: string, value: T, limit: number) {
  map.delete(key)
  map.set(key, value)
  if (map.size > limit) map.delete(map.keys().next().value ?? "")
}

// Rune omits the event timestamp. Measure elapsed time and the edit window
// with the same local clock. Never retain tool arguments, output or patches.
export function observeActivity() {
  const calls = new Map<string, Call>()
  const runs = new Map<string, Run>()
  const completed = new Map<string, boolean>()
  const pending = new Map<string, string>()
  let edits: Edit[] = []
  function reset(root: string) {
    runs.delete(root)
    for (const [key, call] of calls) if (call.root === root) calls.delete(key)
  }
  function receive(type: string, data: unknown, root: string, directory: string, now: number) {
    if (!record(data) || typeof data.sessionID !== "string" || !root) return
    const id = data.sessionID
    let edited = false
    if (type.startsWith("session.inbox.")) {
      if (typeof data.inboxID !== "string") return
      const key = JSON.stringify(["inbox", id, data.inboxID])
      if (type === "session.inbox.enqueued" && !completed.has(key) && record(data.item) && data.item.type === "user") {
        remember(pending, key, root, 500)
        return true
      }
      if (type === "session.inbox.delivered" || type === "session.inbox.cancelled") {
        remember(completed, key, true, 1000)
        return pending.delete(key)
      }
      return
    }
    const step = data.assistantMessageID
    if (typeof step !== "string") return
    const stepKey = JSON.stringify(["step", id, step])
    const key = JSON.stringify(["call", id, step, data.id])
    if ((type.startsWith("session.step.") && completed.has(stepKey)) || completed.has(key)) return
    const run: Run = runs.get(root) ?? { at: now, failures: 0, tests: [], files: [], tasks: [] }
    if (type === "session.step.started") {
      if (record(data.model) && typeof data.model.id === "string") run.model = data.model.id
    } else if (type === "session.step.ended") {
      remember(completed, stepKey, true, 1000)
      if (record(data.tokens) && amount(data.tokens.input) && amount(data.tokens.output))
        run.tokens = (run.tokens ?? 0) + data.tokens.input + data.tokens.output
      if (amount(data.cost)) run.cost = (run.cost ?? 0) + data.cost
      if (Array.isArray(data.files)) {
        const files = data.files.slice(0, 200).filter((s: unknown): s is string => typeof s === "string")
        report(run, files, now)
      }
    } else if (typeof data.id === "string") {
      if (type === "session.tool.input.started" && typeof data.name === "string") {
        if (!calls.has(key)) remember(calls, key, { root, name: data.name, directory, paths: [] }, 300)
      } else {
        const call = calls.get(key)
        const terminal = type === "session.tool.success" || type === "session.tool.failed"
        if (terminal) {
          remember(completed, key, true, 1000)
          calls.delete(key)
        }
        if (!call || call.root !== root) return
        if (type === "session.tool.called" && record(data.input)) {
          const input = data.input
          call.directory = directory || call.directory
          if (call.directory) call.paths = targets(call.name, input, call.directory)
          if (call.name === "todowrite" && Array.isArray(input.todos))
            call.tasks = input.todos
              .slice(0, 50)
              .flatMap((t: unknown) =>
                record(t) && typeof t.content === "string"
                  ? [(t.status === "completed" ? "✓ " : "○ ") + t.content.slice(0, 160)]
                  : [],
              )
          if (/^(bash|shell)$/.test(call.name) && typeof input.command === "string")
            call.test = /^\s*(?:(?:bun|npm|pnpm|yarn|cargo|go) test|pytest|vitest|jest)(?:\s|$)/.test(input.command)
        } else if (terminal) {
          const meta = record(data.metadata) ? data.metadata : {}
          const exit = meta.exit ?? meta.exitCode
          const ok = type === "session.tool.success" && (typeof exit !== "number" || exit === 0)
          run.last = call.name
          run.failures = ok ? 0 : run.failed === call.name ? run.failures + 1 : 1
          run.failed = ok ? undefined : call.name
          if (ok && call.tasks) run.tasks = call.tasks
          if (call.test) run.tests = [...run.tests, { at: now, ok }].slice(-20)
          // `executed` means provider-executed. Local write/edit tools
          // report false on success; only they modify this checkout.
          if (ok && data.executed !== true && call.paths.length) {
            const patches = new Map<string, string>()
            if (Array.isArray(meta.files))
              for (const entry of meta.files.slice(0, 100) as unknown[])
                if (record(entry) && typeof entry.file === "string" && typeof entry.patch === "string")
                  patches.set(entry.file, entry.patch)
            const batch = call.paths.map((file) => {
              const patch = patches.get(file) ?? (call.paths.length === 1 ? meta.diff : undefined)
              const lines = typeof patch === "string" ? changedLines(patch) : []
              return { directory: call.directory, file, id: root, at: now, lines }
            })
            edits = [...edits, ...batch].slice(-500)
            edited = true
            report(run, call.paths, now)
          }
        }
      }
    } else return
    run.at = now
    remember(runs, root, run, 100)
    // Only queue membership and confirmed edits affect the tree model.
    return edited
  }
  function conflicts(now: number, locations: Map<string, string>) {
    edits = edits.filter((e) => now - e.at <= 600000 && (!locations.has(e.id) || locations.get(e.id) === e.directory))
    return overlaps(
      edits.filter((e) => locations.has(e.id)),
      now,
    )
  }
  return {
    receive,
    reset,
    conflicts,
    queued: () => new Set(pending.values()),
    run: (root: string) => runs.get(root),
    tools: (root: string) => [...calls.values()].filter((c) => c.root === root).map((c) => c.name),
    expires: () => (edits.length ? edits[0].at + 600001 : undefined),
  }
}
