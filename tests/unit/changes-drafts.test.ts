import { expect, test } from "bun:test"
import { join } from "node:path"

test("the 2.5 panel leaves out a draft of committed changes, and Use draft works in the panel drawn since", async () => {
  const script = join(import.meta.dir, "../support/drafts.ts")
  const child = Bun.spawn(["bun", "--conditions=browser", script], { stdout: "pipe", stderr: "inherit" })
  const steps: unknown = JSON.parse(await new Response(child.stdout).text())
  const drafted = { box: "Drafted", toasts: [] }
  expect(steps).toEqual({
    plain: drafted,
    committedElsewhere: { box: "", toasts: ["Draft left out"] },
    unreadable: drafted,
    usedAfterReload: { box: "Drafted", kept: "Drafted" },
    returned: { box: "Drafted", kept: "Drafted", toasts: [] },
    returnedAndTyped: { box: "Mine", kept: "Mine", toasts: ["changes.commit.draftReady"] },
    committedAway: { box: "" },
    committedAwayAndTyped: { box: "Next", kept: "Next" },
  })
})
