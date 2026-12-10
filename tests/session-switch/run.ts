// Runs the session-switch suite in headless Chrome against a running server (see vite.config.ts).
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
  chrome.kill()
  rmSync(profile, { recursive: true, force: true })
}
process.on("exit", cleanup)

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
for (let i = 0; i < 100; i++) {
  await Bun.sleep(200)
  if (await evaluate("!!window.suite && !!document.querySelector('.wcp-mode-button')").catch(() => false)) break
}

if (script) {
  console.log(JSON.stringify(await evaluate(`(async () => { ${script} })()`), null, 1))
  socket.close()
  cleanup()
  process.exit(0)
}
const names = (await evaluate("suite.names()")) as string[]
let failed = 0
for (const name of names.filter((item) => item.includes(filter))) {
  const [result] = await evaluate(`suite.run(${JSON.stringify(name)})`)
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
