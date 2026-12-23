import { expect, test } from "bun:test"
import { find, flatten, host, loadGui } from "../support/native-host"

/** The strip in a sidebar this wide, with this many sessions of each kind. */
function strip(width, counts, by = "counts", unread = []) {
  const { ctx } = host({ stores: { stripStyle: { by } } })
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
  return render(new Set(unread), width)
}

test("the strip can scroll at every width, and still starts its first mark over the folder icons", () => {
  for (const width of [120, 148, 170, 226])
    expect(find(strip(width, { "waiting-question": 12, error: 12, busy: 12 }), "loom-activity")).toMatchObject({
      scrollX: true,
      clip: true,
      pl: 5,
    })
})

test("every mark has a button of the same size with the same hover", () => {
  const nodes = flatten(strip(226, { "waiting-question": 1, error: 1, busy: 1 }, "marks", ["error0"]))
  const buttons = nodes.filter(({ args: [props] }) => props?.key?.startsWith("loom-jump-"))
  expect(buttons).toHaveLength(3)
  for (const { args } of buttons) {
    const [props, children] = args
    expect(props).toMatchObject({ direction: "row", align: "center", h: 20, px: 3, radius: 4, hoverGroup: true })
    expect(children.filter((child) => child.args[0].revealOnHover)).toHaveLength(2)
    expect(children.at(-1).args[1][0].args[0]).toMatchObject({ w: 14, h: 14 })
  }
})

test("row marks of every kind are centred in boxes of the same size", () => {
  const { mark } = loadGui("activity.js")
  for (const kind of ["waiting", "error", "running", "unread"]) {
    const [props, children] = mark(kind).args
    expect(props).toEqual({ w: 14, h: 14, center: true })
    expect(children).toHaveLength(1)
  }
})
