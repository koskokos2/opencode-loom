import { strict as assert } from "node:assert"
import { readFileSync, realpathSync } from "node:fs"
import { join, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { Script } from "node:vm"
import { GlobalRegistrator } from "@happy-dom/global-registrator"

const consumer = resolve(process.argv[2] ?? ".")
const entry = (part) => {
  const path = realpathSync(Bun.resolveSync(`opencode-loom${part}`, consumer))
  if (process.argv[2]) {
    const root = realpathSync(join(consumer, "node_modules", "opencode-loom"))
    assert.ok(path.startsWith(root + sep), `Resolved ${part} outside the installed package`)
  }
  return path
}
const server = (await import(pathToFileURL(entry("")).href)).default
assert.equal(server.id, "opencode-worktree-sidebar")
let rpc
const stop = await server.setup({
  rpc: {
    register: async (definition, methods) => {
      assert.equal(definition.id, server.id)
      assert.deepEqual(Object.keys(methods).sort(), Object.keys(definition.methods).sort())
      rpc = methods
      return { events: { emit: async () => {} } }
    },
  },
  tool: { transform: async (edit) => edit({ add: () => {} }), hook: async () => {} },
})
assert.deepEqual(await rpc.agentPrs({ sessionIDs: [] }), { prs: {} })
await stop?.()

// Desktop supplies these imports when it evaluates the CommonJS bundle. The SDK itself is ESM-only.
GlobalRegistrator.register()
try {
  const names = ["solid-js", "solid-js/web", "solid-js/store", "@opencode/plugin/rpc", "@opencode/plugin/gui", "effect"]
  const modules = new Map(await Promise.all(names.map(async (name) => [name, await import(name)])))
  const exported = {}
  const filename = entry("/gui-experimental")
  const load = new Script(`(function(exports,require){${readFileSync(filename, "utf8")}\n})`, {
    filename,
  }).runInThisContext()
  load(exported, (name) => {
    assert.ok(modules.has(name), `Unexpected desktop import: ${name}`)
    return modules.get(name)
  })
  assert.equal(typeof exported.default.setup, "function")
  assert.ok(exported.default.stores.left)
  assert.ok(exported.default.i18n.en["activity.title"])
} finally {
  await GlobalRegistrator.unregister()
}
