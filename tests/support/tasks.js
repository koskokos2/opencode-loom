import { AsyncLocalStorage } from "node:async_hooks"

/** The task whose callback is running, including after each of its awaits. */
const running = new AsyncLocalStorage()

/**
 * A stand-in for Desktop's `task` whose timers run only when a test says so. As in Desktop, cancelling a task also ends
 * the callback it is running: what that callback awaits from Desktop never resumes, and timers it starts never fire.
 */
export function tasks() {
  const original = globalThis.task
  const waiting = new Set()
  function add(seconds, run) {
    const job = { seconds, run, cancelled: false, cancel: () => ((job.cancelled = true), waiting.delete(job)) }
    if (!running.getStore()?.cancelled) waiting.add(job)
    return job
  }
  function start(job) {
    waiting.delete(job)
    return running.run(job, job.run)
  }
  function step() {
    for (const job of [...waiting]) if (waiting.has(job)) void start(job)
  }
  const wait = (seconds = 0) => asDesktop(() => new Promise((resolve) => add(seconds, resolve)))()
  const spawn = (run) => {
    const job = add(0, run)
    void start(job)
    return job
  }
  globalThis.task = { delay: add, defer: (run) => add(0, run), spawn, wait, cancel: (job) => job.cancel() }
  return {
    /** The timers and deferred calls that haven't run, oldest first. */
    waiting,
    /** Runs one of them now. */
    start,
    /** Runs the timers waiting now, but not those they start. */
    step,
    /** Lets a drop of the local connection last long enough to be reported. */
    outlast: async () => {
      for (const job of [...waiting]) if (job.seconds === 10) void start(job)
      await new Promise((resolve) => setImmediate(resolve))
    },
    settle: async () => {
      for (let i = 0; i < 10; i++) {
        step()
        await new Promise((resolve) => setImmediate(resolve))
      }
    },
    restore: () => {
      if (original) globalThis.task = original
      else delete globalThis.task
    },
  }
}

/** Wraps an async call into Desktop, such as an RPC: its reply never reaches a task cancelled in the meantime. */
export function asDesktop(call) {
  return (...args) => {
    const job = running.getStore()
    return new Promise((resolve, reject) => {
      const reply = (settle) => (value) => job?.cancelled || settle(value)
      Promise.resolve(call(...args)).then(reply(resolve), reply(reject))
    })
  }
}
