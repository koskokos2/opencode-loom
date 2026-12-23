import { expect, test } from "bun:test"
import { join } from "node:path"

test("Viewed marks on their way stay with their own PR when the panel moves to another", async () => {
  const script = join(import.meta.dir, "../support/viewed.ts")
  const child = Bun.spawn(["bun", "--conditions=browser", script], { stdout: "pipe", stderr: "inherit" })
  const steps: unknown = JSON.parse(await new Response(child.stdout).text())
  expect(steps).toEqual({
    both: ["PR1 true", "PR2 true", "PR2 false"],
    failedAway: { second: "VIEWED", collapsed: true, first: "UNVIEWED" },
    unread: "none",
    read: "UNVIEWED",
  })
})
