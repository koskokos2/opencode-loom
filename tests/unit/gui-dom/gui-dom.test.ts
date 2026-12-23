import { expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dir, "../../..")

for (const file of readdirSync(import.meta.dir).filter((name) => name.endsWith(".dom.jsx")))
  test(`Desktop 2.5 components in a page: ${file}`, async () => {
    const run = Bun.spawn(
      [
        ...[process.execPath, "test", "--conditions=browser", "--preload", "./tests/support/solid-dom.js"],
        `./tests/unit/gui-dom/${file}`,
      ],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    )
    const [code, out, err] = await Promise.all([
      run.exited,
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ])
    expect(code, out + err).toBe(0)
  }, 30_000)
