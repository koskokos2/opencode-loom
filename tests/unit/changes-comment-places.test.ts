import { expect, test } from "bun:test"
import { join } from "node:path"

test("a comment comes back on its lines when the 2.5 panel returns to its session", async () => {
  const script = join(import.meta.dir, "../support/comment-places.ts")
  const child = Bun.spawn(["bun", "--conditions=browser", script], { stdout: "pipe", stderr: "inherit" })
  const steps: unknown = JSON.parse(await new Response(child.stdout).text())
  const nothing = { text: "" }
  const comment = { line: 2, text: "Why?" }
  expect(steps).toEqual({
    otherFolder: nothing,
    back: nothing,
    read: comment,
    sameFolder: nothing,
    backInSameFolder: comment,
    // One on its way isn't offered again unless it fails.
    postedBefore: nothing,
    posted: nothing,
    failedBefore: nothing,
    failed: comment,
  })
})
