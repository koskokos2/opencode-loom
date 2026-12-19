import { strict as assert } from "node:assert"
import { readFileSync, realpathSync, readdirSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { Script } from "node:vm"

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

// Desktop resolves only local CommonJS sources and built-in host modules.
const manifest = entry("/gui-experimental")
const root = dirname(manifest)
assert.equal(manifest, join(root, "plugin.toml"))
const metadata = Bun.TOML.parse(readFileSync(manifest, "utf8"))
assert.equal(metadata.id, server.id)
assert.equal(metadata.contract, "1.22")
const stores = metadata.stores.map(({ name }) => name)
assert.equal(new Set(stores).size, stores.length, "Duplicate store declaration")
// Compare every shipped Rune module, including deferred imports that never
// execute during plugin registration. A consumer should need no build step.
const checkout = resolve(import.meta.dir, "../gui")
for (const folder of ["", "generated", "icons"]) {
  for (const name of readdirSync(join(checkout, folder))) {
    if (!name.endsWith(".js") && !name.endsWith(".svg") && name !== "plugin.toml") continue
    const source = join(checkout, folder, name)
    const shipped = join(root, folder, name)
    assert.ok(realpathSync(shipped).startsWith(root + sep))
    assert.ok(readFileSync(source).equals(readFileSync(shipped)), `Stale package asset: ${name}`)
  }
}
const imports = new Map([
  ["@opencode/plugin", { defineWindow: (setup) => setup }],
  ["@opencode/ui", {}],
])
function load(filename) {
  assert.ok(realpathSync(filename).startsWith(root + sep))
  const run = new Script(`(function(module, require){${readFileSync(filename, "utf8")}\n})`, {
    filename,
  }).runInThisContext()
  const mod = {}
  run(mod, (name) => {
    if (imports.has(name)) return imports.get(name)
    assert.ok(name.startsWith("./"), `Unexpected desktop import: ${name}`)
    return load(join(dirname(filename), `${name}.js`))
  })
  return mod.exports
}
assert.equal(typeof load(join(root, metadata.entry ?? "init.js")), "function")
const renderer = load(join(root, "generated", "changes-page.js"))
assert.equal(typeof renderer, "string")
assert.ok(renderer.includes("document.createElement"))
new Script(renderer, { filename: "changes-page.js" })
