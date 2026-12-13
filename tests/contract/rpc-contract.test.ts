import { describe, expect, test } from "bun:test"
import { startPlugin } from "../support/plugin-host"
import { Loom } from "../support/seams"

// The desktop GUI and the server plugin ship as separate bundles that call each other through this definition, and
// OpenCode routes requests by its id and method names. Reshaping it is a protocol change, never a refactor: update the
// snapshot (`bun test -u`) only when that is the intent.
describe("RPC contract", () => {
  test("keeps the id the app routes and stores settings by", () => {
    expect(Loom.id).toBe("opencode-worktree-sidebar")
  })

  test("keeps every method's input and output schema and every event's payload", () => {
    expect(JSON.parse(JSON.stringify(Loom))).toMatchSnapshot()
  })

  test("the server registers a handler for exactly the methods the definition lists", async () => {
    const { rpc } = await startPlugin()
    const handlers = Object.keys(rpc).sort()
    expect(handlers).toEqual(Object.keys(Loom.methods).sort())
    for (const name of handlers) expect(typeof (rpc as Record<string, unknown>)[name]).toBe("function")
  })
})
