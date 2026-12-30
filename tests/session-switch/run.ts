// Runs the session-switch suite in headless Chrome, four scenarios at a time by default. Each worker gets its own
// fixture and server, which the run builds and starts itself; only the query of --url (such as ?latency=250) carries
// over. With --workers 1 (and with --eval) it runs in one page against the server at --url, or, with SWITCH_FIXTURE set
// and no server answering there, starts the suite's server for the run (see vite.config.ts).
// --eval also works against the Changes bench page (bench/panel).
// Usage: bun tests/session-switch/run.ts [filter] [--workers N] [--url http://localhost:5198/] [--chrome <path>]
import { spawn, type ChildProcess } from "node:child_process"
import { rmSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { tempDir } from "../support/workspace"

// Connect middleware and timers ignore a callback's promise; this runs the async work on its own, as before.
const detached =
  <A extends unknown[]>(run: (...args: A) => Promise<unknown>) =>
  (...args: A): void =>
    void run(...args)

const args = process.argv.slice(2)
const option = (name: string, fallback: string) => {
  const index = args.indexOf(`--${name}`)
  return index === -1 ? fallback : args.splice(index, 2)[1]
}
const url = option("url", "http://localhost:5198/")
const chromePath = option(
  "chrome",
  process.env.LOOM_CHROMIUM ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
)
// --eval runs an expression in the page once it's ready and prints the result, for investigating a failure.
const script = option("eval", "")
const requested = option("workers", "")
const filter = args[0] ?? ""
if (script && requested && requested !== "1") {
  console.error("--eval runs in a single page; leave out --workers")
  process.exit(2)
}
const workers = script ? 1 : Math.max(1, Number(requested || 4) || 1)
const gitEnv = { GIT_CONFIG_GLOBAL: join(import.meta.dir, "../support/gitconfig"), GIT_CONFIG_NOSYSTEM: "1" }

// Everything started for the run, stopped on any exit.
const cleanups: (() => void)[] = []
const cleanup = () => {
  for (const stop of cleanups.splice(0).reverse()) stop()
}
process.on("exit", cleanup)
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(130))
const fail = (message: string): never => {
  console.error(message)
  cleanup()
  process.exit(2)
}

const reachable = (at: string) =>
  fetch(at, { signal: AbortSignal.timeout(5_000) })
    .then((r) => r.ok)
    .catch(() => false)

/** Starts the suite's server for `fixture` at `at`, stopped with the run, and fails the run if it stops answering. */
async function startServer(at: string, fixture: string, port?: number) {
  // Workers intentionally serve the same project with distinct ports and fixtures.
  const viteArgs = [
    "vite",
    ...(workers > 1 ? ["--bypass-lock"] : []),
    "--config",
    join(import.meta.dir, "vite.config.ts"),
  ]
  let server: ChildProcess | undefined = spawn("bunx", viteArgs, {
    stdio: "ignore",
    env: {
      ...process.env,
      ...gitEnv,
      SWITCH_FIXTURE: fixture,
      SWITCH_STATIC: "1",
      ...(port ? { SWITCH_PORT: String(port) } : {}),
    },
    // Its own process group, so stopping it also stops the vite process bunx starts.
    detached: true,
  })
  const stop = () => {
    try {
      if (server?.pid) process.kill(-server.pid, "SIGTERM")
    } catch {
      // Already gone.
    }
    server = undefined
  }
  cleanups.push(stop)
  for (let i = 0; i < 100 && !(await reachable(at)); i++) await Bun.sleep(200)
  if (!(await reachable(at))) fail(`The suite server at ${at} didn't start`)
  watch(at)
}

/** A server that stops answering mid-run fails the run rather than leaving a scenario waiting for it. */
function watch(at: string) {
  const watchdog = setInterval(
    detached(async () => {
      if (await reachable(at)) return
      fail(`The suite server at ${at} stopped answering`)
    }),
    10_000,
  )
  cleanups.push(() => clearInterval(watchdog))
}

/** Opens `at` in its own headless Chrome and returns a way to evaluate expressions in the page once it's ready. */
async function openPage(at: string) {
  const profile = tempDir("switch-chrome")
  const chrome = spawn(
    chromePath,
    [
      "--headless=new",
      // Chrome picks a free port, so two workers can't end up driving the same page.
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--window-size=1300,900",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      // Ubuntu blocks the sandbox's user namespaces. The pages are the suite's own.
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  )
  let log = ""
  chrome.stderr.on("data", (chunk: Buffer) => (log = (log + chunk.toString()).slice(-4_000)))
  chrome.on("error", (error) => (log += error.message))
  cleanups.push(() => {
    chrome.kill()
    rmSync(profile, { recursive: true, force: true })
  })

  let target: { webSocketDebuggerUrl: string } | undefined
  for (let i = 0; i < 50 && !target; i++) {
    await Bun.sleep(200)
    // Chrome writes the port it picked to the first line of this file.
    const port = await readFile(join(profile, "DevToolsActivePort"), "utf8")
      .then((text) => text.split("\n")[0])
      .catch(() => undefined)
    if (!port) continue
    target = await fetch(`http://127.0.0.1:${port}/json/list`)
      .then((r) => r.json() as Promise<{ type: string; webSocketDebuggerUrl: string }[]>)
      .then((list) => list.find((item) => item.type === "page"))
      .catch(() => undefined)
  }
  if (!target) fail(`Chrome did not start\n${log}`)

  const socket = new WebSocket(target!.webSocketDebuggerUrl)
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }))
  cleanups.push(() => socket.close())
  let id = 0
  const pending = new Map<number, (message: { result?: any; error?: any }) => void>()
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data))
    if (message.method === "Runtime.exceptionThrown")
      console.error("page error:", message.params.exceptionDetails.exception?.description)
    pending.get(message.id)?.(message)
    pending.delete(message.id)
  })
  const send = (method: string, params: object = {}) =>
    new Promise<any>((resolve, reject) => {
      const current = ++id
      pending.set(current, (message) =>
        message.error ? reject(new Error(message.error.message)) : resolve(message.result),
      )
      socket.send(JSON.stringify({ id: current, method, params }))
    })
  const evaluate = async (expression: string) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "evaluate failed")
    return result.result.value
  }

  await send("Runtime.enable")
  await send("Page.enable")
  await send("Emulation.setFocusEmulationEnabled", { enabled: true })
  await send("Page.navigate", { url: at })
  let ready = false
  for (let i = 0; i < 100 && !ready; i++) {
    await Bun.sleep(200)
    ready = await evaluate("!!(window.suite || window.bench)").catch(() => false)
  }
  if (!ready) fail(`The suite page at ${at} didn't load`)
  return evaluate
}

/** A fixture of its own, built in a temporary directory and removed with the run. */
async function makeFixture() {
  const dir = tempDir("switch-fixture")
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const build = spawn("bun", [join(import.meta.dir, "make-fixture.ts"), dir], {
    stdio: "ignore",
    env: { ...process.env, ...gitEnv },
  })
  const code = await new Promise<number | null>((resolve) => build.on("exit", resolve))
  if (code !== 0) fail(`Couldn't build a fixture in ${dir}`)
  return dir
}

/** A port from `from` up that nothing answers on yet. */
async function freePort(from: number, taken: Set<number>) {
  for (let port = from; port < from + 200; port++) {
    if (taken.has(port) || (await reachable(`http://localhost:${port}/`))) continue
    taken.add(port)
    return port
  }
  return fail("No free port for a suite server")
}

/** One page per worker: the given server in single-worker mode, otherwise a fixture and server of its own. */
async function startWorkers() {
  if (workers === 1) {
    if (!(await reachable(url))) {
      if (!process.env.SWITCH_FIXTURE)
        fail(`No suite server at ${url}; set SWITCH_FIXTURE to start one, or start it yourself (see README.md).`)
      await startServer(url, process.env.SWITCH_FIXTURE!)
    } else watch(url)
    return [await openPage(url)]
  }
  const taken = new Set<number>()
  const ports: number[] = []
  for (let i = 0; i < workers; i++) ports.push(await freePort(5300, taken))
  const worker = async (port: number) => {
    const at = `http://localhost:${port}/${new URL(url).search}`
    await startServer(at, await makeFixture(), port)
    return openPage(at)
  }
  // The first page to load fills vite's shared dependency cache; servers that start meanwhile could rebuild it under it.
  const first = await worker(ports[0])
  return [first, ...(await Promise.all(ports.slice(1).map(worker)))]
}

const pages = await startWorkers()

if (script) {
  console.log(JSON.stringify(await pages[0](`(async () => { ${script} })()`), null, 1))
  cleanup()
  process.exit(0)
}

// A scenario that hangs, for example because the server went away, fails rather than stalling the run.
const SCENARIO_LIMIT_MS = 180_000
const withLimit = <T>(work: Promise<T>, name: string) =>
  Promise.race([
    work,
    Bun.sleep(SCENARIO_LIMIT_MS).then(() => {
      throw new Error(`${name} took over ${SCENARIO_LIMIT_MS / 1000}s`)
    }),
  ])

/** What a page stuck in a scenario is doing: whether it still answers and paints, and its latest RPC calls. */
const probe = (evaluate: (expression: string) => Promise<unknown>) =>
  Promise.race([
    evaluate(`(async () => JSON.stringify({
      url: location.href,
      visibility: document.visibilityState,
      paints: await new Promise((resolve) => {
        requestAnimationFrame(() => resolve(true))
        setTimeout(() => resolve(false), 2000)
      }),
      lastCalls: suite.calls.slice(-8).map((call) => call.method + " " + Math.round(performance.now() - call.at) + "ms ago"),
      settleTimeouts: suite.timeouts.slice(-3),
    }))()`).catch((cause: Error) => `the page couldn't be probed: ${cause.message}`),
    Bun.sleep(5_000).then(() => "the page doesn't answer: its main thread is busy"),
  ])

const names = ((await pages[0]("suite.names()")) as string[]).filter((item) => item.includes(filter))
// With several workers, the longest scenarios (slow diff reloads and PR tabs) start first, so none of them is left
// running alone at the end.
const SLOW = /evicted|pr tabs:/
const queue = workers > 1 ? [...names.filter((n) => SLOW.test(n)), ...names.filter((n) => !SLOW.test(n))] : [...names]
const failures: { name: string; issues: string[] }[] = []
const started = performance.now()
await Promise.all(
  pages.map(async (evaluate) => {
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
      let hung: string[] | undefined
      const [result] = await withLimit(evaluate(`suite.run(${JSON.stringify(name)})`), name).catch(
        async (cause: Error) => {
          hung = [cause.message, await probe(evaluate)]
          return []
        },
      )
      // A page that hung stays busy with that scenario, so its worker stops and the others take the rest.
      if (hung) {
        failures.push({ name, issues: hung })
        console.log(`FAIL  ${name}\n        ${hung.join("\n        ")}`)
        return
      }
      if (result.pass) console.log(`pass  ${name}  (${(result.ms / 1000).toFixed(1)}s)`)
      else {
        failures.push({ name, issues: result.issues })
        console.log(`FAIL  ${name}`)
        for (const issue of result.issues) console.log(`        ${issue}`)
      }
    }
  }),
)
if (queue.length) {
  failures.push({ name: `${queue.length} scenarios`, issues: ["didn't run: every page hung"] })
  console.log(`\n${queue.length} scenarios didn't run: every page hung`)
}
const elapsed = `${names.length} scenarios in ${Math.round((performance.now() - started) / 1000)}s`
if (failures.length) {
  // With several workers the failures are spread through the output, so they're listed again together.
  if (workers > 1) console.log(`\nFailed:\n${failures.map((failure) => `  ${failure.name}`).join("\n")}`)
  console.log(`\n${failures.length} failed; ${elapsed}`)
} else console.log(`\nall passed; ${elapsed}`)
cleanup()
process.exit(failures.length ? 1 : 0)
