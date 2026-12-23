import { expect, test } from "bun:test"
import { find, host, loadGui } from "../support/native-host"

/** The strip in a sidebar this wide, with this many sessions of each kind. */
function strip(width, counts) {
  const { ctx } = host({ stores: { stripStyle: { by: "counts" } } })
  const items = Object.entries(counts).flatMap(([status, count]) =>
    Array.from({ length: count }, (_, i) => ({ id: status + i, title: "Task", status })),
  )
  const model = { groups: [{ path: "/app", name: "app", items }], pinned: [] }
  const prefs = { options: () => ({ hidden: new Set() }), sidebar: () => ({ only: "" }) }
  const { createStrip } = loadGui("activity.js")
  const render = createStrip(
    ctx,
    { prefs, prs: new Map(), groups: () => model },
    () => {},
    {},
    () => {},
  )
  return find(render(new Set(), width), "loom-activity")
}

test("the strip can scroll at every width, and still starts its first mark over the folder icons", () => {
  const { leadInset } = loadGui("activity-layout.js")
  for (const width of [120, 148, 170, 226])
    expect(strip(width, { "waiting-question": 12, error: 12, busy: 12 })).toMatchObject({
      scrollX: true,
      clip: true,
      pl: leadInset("waiting"),
    })
})
