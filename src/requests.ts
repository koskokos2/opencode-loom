// OpenCode Desktop sends a window's API calls through a queue of four connections, shared with the app's own calls such
// as creating a session. Loom's automatic reads go through one scheduler per window so they never take all four: the
// lanes share a limit below the app's, background work has a smaller cap, and requests asking for the same thing
// share one call.

export type Lane = "interactive" | "background" | "maintenance"

/** Callers asking for one key while its request runs share it. Failures aren't kept, so the next ask starts over. */
export function createShared<T>() {
  const pending = new Map<string, Promise<T>>()
  const followUps = new Map<string, Promise<T>>()
  const start = (key: string, task: () => Promise<T>) => {
    let started: Promise<T>
    try {
      started = task()
    } catch (cause) {
      started = Promise.reject(cause)
    }
    const shared: Promise<T> = started.finally(() => {
      if (pending.get(key) === shared) pending.delete(key)
    })
    pending.set(key, shared)
    return shared
  }
  return {
    /**
     * Runs `task` for `key`, or joins the request already running for it. A `fresh` caller needs a result read after
     * it asked, so it waits for a running request and then shares one follow-up with the other fresh callers.
     */
    run(key: string, task: () => Promise<T>, options?: { fresh?: boolean }): Promise<T> {
      const running = pending.get(key)
      if (!running) return start(key, task)
      if (!options?.fresh) return running
      let next = followUps.get(key)
      if (!next) {
        next = running
          .catch(() => undefined)
          .then(() => {
            followUps.delete(key)
            return pending.get(key) ?? start(key, task)
          })
        followUps.set(key, next)
      }
      return next
    },
    running: (key: string) => pending.has(key),
  }
}

type Job = { lane: Lane; label: string; at: number; begin: () => void; drop: () => void }
export type SchedulerStats = {
  running: Record<Lane, number>
  queued: number
  started: number
  longestWaitMs: number
}

/**
 * Runs at most `limit` requests at once. Interactive requests go first; background and maintenance requests have
 * their own caps, and a request that has waited `ageMs` ranks with interactive ones so a busy panel can't starve them.
 */
export function createScheduler(options?: {
  limit?: number
  caps?: Partial<Record<Lane, number>>
  ageMs?: number
  warnMs?: number
  now?: () => number
  onWait?: (message: string) => void
}) {
  const limit = options?.limit ?? 3
  const caps: Record<Lane, number> = {
    interactive: limit,
    background: Math.min(limit, 2),
    maintenance: 1,
    ...options?.caps,
  }
  const ageMs = options?.ageMs ?? 4_000
  const warnMs = options?.warnMs ?? 2_000
  const now = options?.now ?? Date.now
  // oxlint-disable-next-line no-console -- without a handler, slow requests are only reported to the developer console
  const onWait = options?.onWait ?? ((message: string) => console.warn(`[loom-requests] ${message}`))
  const queue: Job[] = []
  const running: Record<Lane, number> = { interactive: 0, background: 0, maintenance: 0 }
  const labels = new Map<number, string>()
  let total = 0
  let started = 0
  let longestWaitMs = 0
  let slow = 0
  let githubAt = 0
  let nextId = 0
  let disposed = false

  const rank = (job: Job, at: number) =>
    job.lane === "interactive" || at - job.at >= ageMs ? 2 : job.lane === "background" ? 1 : 0
  const pump = () => {
    while (total < limit) {
      const at = now()
      let best = -1
      for (let i = 0; i < queue.length; i++) {
        const job = queue[i]
        if (running[job.lane] >= caps[job.lane]) continue
        if (best === -1 || rank(job, at) > rank(queue[best], at)) best = i
      }
      if (best === -1) return
      const [job] = queue.splice(best, 1)
      job.begin()
    }
  }

  const schedule = <T>(
    lane: Lane,
    task: () => Promise<T>,
    scheduleOptions?: { signal?: AbortSignal; label?: string },
  ) =>
    new Promise<T>((resolve, reject) => {
      const signal = scheduleOptions?.signal
      const aborted = (): unknown => signal?.reason ?? new DOMException("The operation was aborted.", "AbortError")
      if (disposed) return reject(new DOMException("The scheduler was disposed.", "AbortError"))
      if (signal?.aborted) return reject(aborted())
      const label = scheduleOptions?.label ?? lane
      const onAbort = () => {
        const index = queue.indexOf(job)
        if (index === -1) return
        queue.splice(index, 1)
        reject(aborted())
      }
      const job: Job = {
        lane,
        label,
        at: now(),
        begin: () => {
          signal?.removeEventListener("abort", onAbort)
          const id = nextId++
          const waited = now() - job.at
          longestWaitMs = Math.max(longestWaitMs, waited)
          if (waited >= warnMs) {
            slow++
            onWait(
              `${label} (${lane}) waited ${waited}ms behind ${[...labels.values()].join(", ") || "nothing"}; ` +
                `${queue.length} more queued`,
            )
          }
          running[lane]++
          total++
          started++
          labels.set(id, label)
          let result: Promise<T>
          try {
            result = task()
          } catch (cause) {
            result = Promise.reject(cause)
          }
          result
            .then((value) => {
              if (
                label.startsWith("github") &&
                value &&
                typeof value === "object" &&
                "status" in value &&
                value.status === "ok"
              )
                githubAt = now()
              resolve(value)
            }, reject)
            .finally(() => {
              labels.delete(id)
              running[lane]--
              total--
              pump()
            })
        },
        drop: () => {
          signal?.removeEventListener("abort", onAbort)
          reject(new DOMException("The scheduler was disposed.", "AbortError"))
        },
      }
      signal?.addEventListener("abort", onAbort, { once: true })
      queue.push(job)
      pump()
    })

  return {
    schedule,
    /** `target` with each method call scheduled in `lane`; its `events` pass through. */
    wrap<T extends object>(target: T, lane: Lane): T {
      return new Proxy(target, {
        get(object, property, receiver) {
          const value = Reflect.get(object, property, receiver)
          if (property === "events" || typeof value !== "function") return value
          return (...args: unknown[]) =>
            schedule(lane, async () => (await Reflect.apply(value, object, args)) as unknown, {
              label: String(property),
            })
        },
      })
    },
    stats: (): SchedulerStats => ({ running: { ...running }, queued: queue.length, started, longestWaitMs }),
    diagnostics: () => ({
      slow,
      githubAt,
      limit,
      github: [...labels.values()].filter((label) => label.startsWith("github")).length,
    }),
    /** Rejects every queued request; requests already running finish. Later requests reject at once. */
    dispose() {
      disposed = true
      for (const job of queue.splice(0)) job.drop()
    },
  }
}
export type Scheduler = ReturnType<typeof createScheduler>
