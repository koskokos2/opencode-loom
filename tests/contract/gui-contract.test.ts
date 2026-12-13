import { beforeAll, describe, expect, test } from "bun:test"
import { join } from "node:path"

type GuiDefinition = {
  keys: string[]
  icons: string[]
  stores: Record<string, { scope: string; initial: unknown; schema: unknown }>
  i18n: Record<string, Record<string, string>>
  css: { length: number; sha256: string }
}

const outDir = join(import.meta.dir, "../.cache/gui-contract")
let definition: GuiDefinition

beforeAll(async () => {
  const child = Bun.spawn(["bun", "--conditions=browser", join(import.meta.dir, "gui-definition.ts"), outDir], {
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  if (code !== 0) throw new Error(`gui-definition.ts failed (${code}):\n${stderr}`)
  definition = JSON.parse(stdout)
}, 120_000)

// What the GUI bundle exposes to the app. Stores are saved user data: renaming one, or changing its schema or initial
// value, resets or breaks what people have saved, so a refactor must leave this snapshot untouched.
describe("GUI plugin definition", () => {
  test("exposes the same parts to the app", () => {
    expect(definition.keys).toEqual(["i18n", "icons", "setup", "stores"])
  })

  test("keeps every store's name, scope, schema and initial value", () => {
    expect(definition.stores).toMatchSnapshot()
  })

  test("registers the same icons", () => {
    expect(definition.icons).toMatchSnapshot()
  })

  test("keeps every English string, by key", () => {
    expect(definition.i18n).toMatchSnapshot()
  })

  // On a mismatch, compare tests/.cache/gui-contract/gui.css with the same file from a run on the earlier commit.
  test("adds the same CSS rules in the same order", () => {
    expect(definition.css).toMatchSnapshot()
  })
})
