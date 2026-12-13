import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tempDir } from "../../support/git-fixture"
import { startPlugin } from "../../support/plugin-host"
import { installQuickAction, quickActionStatus, readClipboard } from "../../support/seams"

// Nothing here installs the Quick Action or reads the user's clipboard: the macOS paths that depend on the Services
// folder run in a child process whose home directory is a temporary path, and the other platforms' answers are
// checked by pretending to be Linux.

const platform = Object.getOwnPropertyDescriptor(process, "platform")!
afterEach(() => {
  Object.defineProperty(process, "platform", platform)
})
const pretendLinux = () => Object.defineProperty(process, "platform", { ...platform, value: "linux" })

async function inHome(home: string, action: "status" | "install") {
  const child = Bun.spawn(["bun", join(import.meta.dir, "quick-action-host.ts"), action], {
    env: { ...process.env, HOME: home, LOOM_TEST_HOME: home },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code !== 0) throw new Error(stderr)
  return JSON.parse(stdout) as unknown
}

describe("on other platforms than macOS", () => {
  test("the Quick Action is unsupported and can't be installed", async () => {
    pretendLinux()
    expect(await quickActionStatus()).toEqual({ supported: false, installed: false })
    expect(await installQuickAction()).toEqual({ ok: false, output: "Quick Actions are only available on macOS." })
  })

  test("the clipboard reads as empty", async () => {
    pretendLinux()
    expect(await readClipboard()).toBe("")
  })

  test("the RPC methods answer the same", async () => {
    const { rpc, signal } = await startPlugin()
    pretendLinux()
    expect(await rpc.quickActionStatus({}, signal())).toEqual({ supported: false, installed: false })
    expect(await rpc.installQuickAction({}, signal())).toEqual({
      ok: false,
      output: "Quick Actions are only available on macOS.",
    })
    expect(await rpc.readClipboard({}, signal())).toBe("")
  })
})

describe.skipIf(process.platform !== "darwin")("on macOS", () => {
  test("the Quick Action is supported; whether it's installed depends on this machine", async () => {
    const status = await quickActionStatus()
    expect(status.supported).toBe(true)
    expect(typeof status.installed).toBe("boolean")
  })

  test("the Quick Action is supported, and installed once its workflow is in the user's Services folder", async () => {
    const home = tempDir("home")
    expect(await inHome(home, "status")).toEqual({ supported: true, installed: false })
    const contents = join(home, "Library", "Services", "Review PR in Loom.workflow", "Contents")
    mkdirSync(contents, { recursive: true })
    expect(await inHome(home, "status")).toEqual({ supported: true, installed: false })
    writeFileSync(join(contents, "document.wflow"), "")
    expect(await inHome(home, "status")).toEqual({ supported: true, installed: true })
  })

  test("installing reports why the workflow couldn't be written", async () => {
    const home = join(tempDir("home"), "not-a-directory")
    writeFileSync(home, "")
    const result = (await inHome(home, "install")) as { ok: boolean; output: string }
    expect(result.ok).toBe(false)
    expect(result.output).toMatch(/ENOTDIR|not a directory/i)
  })
})
