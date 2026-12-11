// Runs the session-switch suite in headless Chrome. With SWITCH_FIXTURE set and no server at the URL, it starts the
// suite's server for the run and stops it after; otherwise it uses the server already running (see vite.config.ts).
// --eval also works against the Changes bench page (bench/panel).
// Usage: bun tests/session-switch/run.ts [filter] [--url http://localhost:5198/] [--chrome <path>]
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const args = process.argv.slice(2)
const option = (name: string, fallback: string) => {
  const index = args.indexOf(`--${name}`)
  return index === -1 ? fallback : args.splice(index, 2)[1]!
}
const url = option("url", "http://localhost:5198/")
const chromePath = option("chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
// --eval runs an expression in the page once it's ready and prints the result, for investigating a failure.
const script = option("eval", "")
const filter = args[0] ?? ""

const stopServer = () => {
  try {
    if (server?.pid) process.kill(-server.pid, "SIGTERM")
  } catch {
    // Already gone.
  }
  server = undefined
}
const reachable = () =>
  fetch(url, { signal: AbortSignal.timeout(5_000) })
    .then((r) => r.ok)
    .catch(() => false)
let server: ReturnType<typeof spawn> | undefined
if (!(await reachable())) {
  if (!process.env.SWITCH_FIXTURE) {
    console.error(`No suite server at ${url}; set SWITCH_FIXTURE to start one, or start it yourself (see README.md).`)
    process.exit(2)
  }
  server = spawn("bunx", ["vite", "--config", join(import.meta.dir, "vite.config.ts")], {
    stdio: "ignore",
    env: process.env,
    // Its own process group, so stopping it also stops the vite process bunx starts.
    detached: true,
  })
  for (let i = 0; i < 100 && !(await reachable()); i++) await Bun.sleep(200)
  if (!(await reachable())) {
    stopServer()
    console.error("The suite server didn't start")
    process.exit(2)
  }
}
// A server that stops answering mid-run fails the run rather than leaving a scenario waiting for it.
const watchdog = setInterval(async () => {
  if (await reachable()) return
  console.error(`The suite server at ${url} stopped answering`)
  cleanup()
  process.exit(2)
}, 10_000)

const profile = mkdtempSync(join(tmpdir(), "switch-chrome-"))
const port = 9300 + Math.floor(Math.random() * 500)
const chrome = spawn(
  chromePath,
  [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--window-size=1300,900",
    "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "about:blank",
  ],
  { stdio: "ignore" },
)
const cleanup = () => {
  clearInterval(watchdog)
  stopServer()
  chrome.kill()
  rmSync(profile, { recursive: true, force: true })
}
process.on("exit", cleanup)
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(130))

let target: { webSocketDebuggerUrl: string } | undefined
for (let i = 0; i < 50 && !target; i++) {
  await Bun.sleep(200)
  target = await fetch(`http://127.0.0.1:${port}/json/list`)
    .then((r) => r.json() as Promise<{ type: string; webSocketDebuggerUrl: string }[]>)
    .then((list) => list.find((item) => item.type === "page"))
    .catch(() => undefined)
}
if (!target) throw new Error("Chrome did not start")

const socket = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }))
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
await send("Page.navigate", { url })
let ready = false
for (let i = 0; i < 100 && !ready; i++) {
  await Bun.sleep(200)
  ready = await evaluate("!!(window.suite || window.bench)").catch(() => false)
}
if (!ready) {
  console.error("The suite page didn't load")
  cleanup()
  process.exit(2)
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

if (script) {
  console.log(JSON.stringify(await evaluate(`(async () => { ${script} })()`), null, 1))
  socket.close()
  cleanup()
  process.exit(0)
}
const names = (await evaluate("suite.names()")) as string[]
let failed = 0
for (const name of names.filter((item) => item.includes(filter))) {
  const [result] = await withLimit(evaluate(`suite.run(${JSON.stringify(name)})`), name).catch((cause: Error) => {
    console.error(cause.message)
    cleanup()
    process.exit(2)
  })
  if (result.pass) console.log(`pass  ${name}  (${(result.ms / 1000).toFixed(1)}s)`)
  else {
    failed++
    console.log(`FAIL  ${name}`)
    for (const issue of result.issues) console.log(`        ${issue}`)
  }
}
console.log(failed ? `\n${failed} failed` : "\nall passed")
socket.close()
cleanup()
process.exit(failed ? 1 : 0)
