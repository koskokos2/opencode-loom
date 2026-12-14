import type { ServerRef } from "@opencode/plugin/gui"
import { createEffect, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { loadedSession } from "../session-info"

type Task = { text: string; done: boolean }
type Tool = { name: string; test?: boolean; tasks?: Task[] }
type Run = {
  at: number
  model?: string
  tool?: string
  last?: string
  cost: number
  tokens: number
  errors: number
  failed?: string
  tasks?: Task[]
  tests: { at: number; ok: boolean }[]
  reported: { path: string; at: number }[]
}

function tasks(input: unknown): Task[] | undefined {
  if (!Array.isArray(input)) return
  return input.slice(0, 50).flatMap((item: unknown) => {
    if (!item || typeof item !== "object" || !("content" in item) || typeof item.content !== "string") return []
    return [{ text: item.content.slice(0, 160), done: "status" in item && item.status === "completed" }]
  })
}

// Keep only bounded, per-run summaries in the window. Never retain command lines or tool output.
export function createAgentRuns(server: () => ServerRef | undefined) {
  const [runs, set] = createStore<Partial<Record<string, Run>>>({})
  createEffect(() => {
    const data = server()?.data
    if (!data) return
    const calls = new Map<string, Tool>()
    const order = new Set<string>()
    const busy = new Map<string, number | undefined>()
    function update(id: string, at: number, change: (run: Run) => Partial<Run>) {
      if (!data) return
      const root = data.session.root(id)
      const start = loadedSession(data, root)?.time.busy
      const previous = runs[root]
      const fresh = !previous || (start !== undefined && start !== busy.get(root))
      const run: Run = fresh ? { at, cost: 0, tokens: 0, reported: [], tests: [], errors: 0 } : previous
      busy.set(root, start)
      order.delete(root)
      order.add(root)
      if (order.size > 100) {
        const oldest = order.values().next().value
        if (oldest) {
          order.delete(oldest)
          busy.delete(oldest)
          set(oldest, undefined)
        }
      }
      if (fresh) set(root, undefined)
      set(root, { ...run, ...change(run), at })
    }
    const callKey = (id: string, call: string) => `${id}:${call}`
    onCleanup(
      data.on("session.step.started", (e) => update(e.data.sessionID, e.created, () => ({ model: e.data.model.id }))),
    )
    onCleanup(
      data.on("session.tool.input.started", (e) => {
        const { sessionID, id, name } = e.data
        calls.set(callKey(sessionID, id), { name })
        if (calls.size > 300) calls.delete(calls.keys().next().value ?? "")
        update(sessionID, e.created, () => ({ tool: name }))
      }),
    )
    onCleanup(
      data.on("session.tool.called", (e) => {
        const { sessionID, id, input } = e.data
        const call = calls.get(callKey(sessionID, id))
        if (!call) return
        if (call.name === "todowrite") call.tasks = tasks(input.todos)
        if (/^(bash|shell)$/.test(call.name) && typeof input.command === "string")
          call.test = /^\s*(?:(?:bun|npm|pnpm|yarn|cargo|go) test|pytest|vitest|jest)(?:\s|$)/.test(input.command)
      }),
    )
    onCleanup(data.on("session.tool.progress", (e) => update(e.data.sessionID, e.created, () => ({}))))
    function finish(id: string, key: string, at: number, ok: boolean) {
      const tool = calls.get(callKey(id, key))
      calls.delete(callKey(id, key))
      if (!tool) return
      update(id, at, (run) => ({
        tool: run.tool === tool.name ? undefined : run.tool,
        last: tool.name,
        failed: ok ? undefined : tool.name,
        errors: ok ? 0 : run.failed === tool.name ? run.errors + 1 : 1,
        tasks: ok && tool.tasks ? tool.tasks : run.tasks,
        tests: tool.test ? [...run.tests, { at, ok }].slice(-20) : run.tests,
      }))
    }
    onCleanup(
      data.on("session.tool.success", (e) => {
        const exit = e.data.metadata?.exit ?? e.data.metadata?.exitCode
        finish(e.data.sessionID, e.data.id, e.created, typeof exit !== "number" || exit === 0)
      }),
    )
    onCleanup(data.on("session.tool.failed", (e) => finish(e.data.sessionID, e.data.id, e.created, false)))
    onCleanup(
      data.on("session.step.ended", (e) => {
        const { sessionID, files, tokens, cost } = e.data
        update(sessionID, e.created, (run) => ({
          reported: files?.length
            ? [
                ...new Map(
                  [...run.reported, ...files.slice(0, 200).map((path) => ({ path, at: e.created }))].map((item) => [
                    item.path,
                    item,
                  ]),
                ).values(),
              ].slice(-200)
            : run.reported,
          tokens: run.tokens + tokens.input + tokens.output,
          cost: run.cost + cost,
        }))
      }),
    )
    onCleanup(() => {
      for (const id of order) set(id, undefined)
    })
  })
  return runs
}
