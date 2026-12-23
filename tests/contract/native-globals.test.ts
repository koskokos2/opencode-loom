import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "../..")
const generated = join(root, "gui/generated")

// Lint leaves generated files out, so what their sources pull in is only seen here.
test("generated code for Desktop 2.6 uses only what its engine has", () => {
  const lint = readFileSync(join(root, ".oxlintrc.json"), "utf8")
  const list = /"no-restricted-globals": \[([^\]]*)\]/.exec(lint)?.[1] ?? ""
  const missing = [...list.matchAll(/"(\w+)"/g)].map((match) => match[1]).filter((name) => name !== "error")
  expect(missing).toContain("Intl")
  const used = new RegExp(`(?<![\\w$.])(?:new\\s+)?(${missing.join("|")})(?:\\.\\w|\\()`, "g")
  // The Changes page runs in a web view.
  const files = readdirSync(generated).filter((file) => file.endsWith(".js") && file !== "changes-page.js")
  const found = files.flatMap((file) =>
    [...readFileSync(join(generated, file), "utf8").matchAll(used)].map((match) => `${file}: ${match[1]}`),
  )
  expect(found).toEqual([])
})
