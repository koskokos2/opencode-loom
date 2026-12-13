import { expect, test } from "bun:test"
import { startPlugin } from "../support/plugin-host"
import { plugin } from "../support/seams"

// OpenCode keys saved pins, unread marks and settings by the plugin id, and agents see the tools the plugin adds by
// name, description and input schema, so all of them are part of what users depend on.
test("keeps the plugin id", () => {
  expect(plugin.id).toBe("opencode-worktree-sidebar")
})

test("adds the same tools for agents, with the same descriptions and inputs", async () => {
  const { tools } = await startPlugin()
  expect(tools.map(({ name, description, input }) => ({ name, description, input }))).toMatchSnapshot()
})

test("watches the same tool hooks", async () => {
  const { hooks } = await startPlugin()
  expect(Object.fromEntries(Object.entries(hooks).map(([name, handlers]) => [name, handlers.length]))).toEqual({
    "execute.before": 1,
    "execute.after": 1,
  })
})
