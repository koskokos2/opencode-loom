import { loadedSession } from "../session-info"
import type { ServerRef } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { formatElapsed, RELATIVE_TIME_TICK_MS } from "../format"
import type { SessionRow } from "../session-types"

// The two largest units, e.g. "45s", "1m 05s", "1h 23m", "1d 2h".
const RUN_GRACE_MS = 2_000

const ATTENTION_DELAY_MS = 1_200

export type ActivityDeps = {
  server: () => ServerRef | undefined
  sessions: Accessor<SessionRow[] | undefined>
}

export function createActivity(deps: ActivityDeps) {
  const { server, sessions } = deps

  // A session counts as running while it or any of its subagents runs, or it has queued prompts, as in the app's own
  // sidebar. Handoffs between a parent and its subagents leave short gaps with nothing running, so a run is only over
  // once the family has been quiet for RUN_GRACE_MS; until then it keeps its spinner and its start time.
  const busyRoots = createMemo(() => {
    const data = server()?.data
    if (!data) return new Set<string>()
    const roots = new Set(data.session.active().map((id) => data.session.root(id)))
    for (const session of sessions() ?? []) {
      if (data.session.pending.list(session.id).some((item) => item.type !== "synthetic")) roots.add(session.id)
    }
    return roots
  })
  const [runs, setRuns] = createStore<Partial<Record<string, { start: number; quietSince?: number }>>>({})
  const graceTimers = new Map<string, ReturnType<typeof setTimeout>>()
  onCleanup(() => graceTimers.forEach(clearTimeout))
  const runStart = (id: string) => {
    const live = loadedSession(server()?.data, id)?.time
    const row = (sessions() ?? []).find((session) => session.id === id)
    const busy = live?.busy ?? row?.busy
    const idle = live?.idle ?? row?.idle
    return busy !== undefined && (idle === undefined || busy > idle) ? busy : Date.now()
  }
  createEffect(() => {
    const roots = busyRoots()
    for (const id of roots) {
      clearTimeout(graceTimers.get(id))
      graceTimers.delete(id)
      if (!runs[id]) setRuns(id, { start: runStart(id) })
      else if (runs[id].quietSince !== undefined) setRuns(id, "quietSince", undefined)
    }
    for (const id of Object.keys(runs)) {
      if (roots.has(id) || graceTimers.has(id)) continue
      setRuns(id, "quietSince", Date.now())
      graceTimers.set(
        id,
        setTimeout(() => {
          graceTimers.delete(id)
          setRuns(id, undefined)
        }, RUN_GRACE_MS),
      )
    }
  })
  const running = (id: string) => !!runs[id]

  // A session waits for the user when it or one of its subagents has a pending permission request or question.
  // The app may approve permission requests on its own, which plugins can't see, so one only counts once it has
  // stayed pending for ATTENTION_DELAY_MS; until then the session keeps its running spinner.
  const asking = createMemo(() => {
    const data = server()?.data
    if (!data) return new Set<string>()
    return new Set(data.session.form.sessions().map((id) => data.session.root(id)))
  })
  // Pending permission requests by ID, each with the root session it holds up.
  const permissionRequests = createMemo(() => {
    const data = server()?.data
    const requests = new Map<string, string>()
    if (!data) return requests
    for (const id of data.session.permission.sessions()) {
      for (const request of data.session.permission.list(id)) requests.set(request.id, data.session.root(id))
    }
    return requests
  })
  // Requests that have stayed pending past ATTENTION_DELAY_MS. Each request is timed on its own, so a run of quickly
  // approved requests never adds up to one long wait.
  const [overdue, setOverdue] = createSignal(new Set<string>())
  const permissionTimers = new Map<string, ReturnType<typeof setTimeout>>()
  onCleanup(() => permissionTimers.forEach(clearTimeout))
  createEffect(() => {
    const requests = permissionRequests()
    const shown = untrack(overdue)
    for (const id of requests.keys()) {
      if (permissionTimers.has(id) || shown.has(id)) continue
      permissionTimers.set(
        id,
        setTimeout(() => {
          permissionTimers.delete(id)
          if (permissionRequests().has(id)) setOverdue((prev) => new Set(prev).add(id))
        }, ATTENTION_DELAY_MS),
      )
    }
    for (const [id, timer] of permissionTimers) {
      if (requests.has(id)) continue
      clearTimeout(timer)
      permissionTimers.delete(id)
    }
    if ([...shown].some((id) => !requests.has(id))) setOverdue(new Set([...shown].filter((id) => requests.has(id))))
  })
  const permissionWaiting = createMemo(() => {
    const requests = permissionRequests()
    return new Set([...overdue()].flatMap((id) => requests.get(id) ?? []))
  })
  const needsAttention = (id: string) => asking().has(id) || permissionWaiting().has(id)
  // Requests that arrived before this window opened are only known once loaded; events keep them current after.
  const requestsLoaded = new Set<string>()
  createEffect(() => {
    const data = server()?.data
    if (!data) return
    for (const session of sessions() ?? []) {
      if (requestsLoaded.has(session.id) || !running(session.id)) continue
      requestsLoaded.add(session.id)
      void data.session.permission.sync(session.id).catch(() => undefined)
      void data.session.form.sync(session.id).catch(() => undefined)
    }
  })

  const [now, setNow] = createSignal(Date.now())
  const clock = setInterval(() => setNow(Date.now()), 1_000)
  onCleanup(() => clearInterval(clock))
  // Relative times only change by the minute, so the rows showing them needn't re-render every second.
  const [labelNow, setLabelNow] = createSignal(Date.now())
  const labelClock = setInterval(() => setLabelNow(Date.now()), RELATIVE_TIME_TICK_MS)
  onCleanup(() => clearInterval(labelClock))
  const elapsed = (session: SessionRow) => {
    const run = runs[session.id]
    return run ? formatElapsed(Math.max(0, now() - run.start)) : undefined
  }
  return { busyRoots, elapsed, labelNow, needsAttention, now, running }
}
