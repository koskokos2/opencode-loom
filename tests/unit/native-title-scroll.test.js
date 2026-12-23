import { expect, test } from "bun:test"
import { find, flatten, host, loadGui, signal, tasks } from "../support/native-host"

function setup(stores) {
  const { ctx } = host({ stores })
  let reduced = false
  ctx.FocusChanged = signal()
  ctx.services.App.ReducedMotion = () => reduced
  ctx.services.App.ReducedMotionChanged = signal()
  ctx.services.I18n.Direction = () => "ltr"
  let ids = 0
  ctx.services.System.RandomId = () => String(++ids)
  const { titleScroll } = loadGui("title-scroll")
  const { folderDetails } = require("../../gui/folder-details")
  const titles = titleScroll(ctx)
  const shown = { Get: () => ({ shown: true }) }
  const data = {
    git: new Map([["/app", { branch: "feature/long-branch-name", changes: 2 }]]),
    prs: new Map(),
    prefs: { branch: shown, counts: shown },
  }
  return {
    titles,
    data,
    details: () => folderDetails(data, "/app", {}, false, {}, titles, "loom-dir-/app"),
    reduce: () => {
      reduced = true
      ctx.services.App.ReducedMotionChanged.Fire()
    },
  }
}
const branchHelp = (nodes) => flatten(nodes).find(({ args }) => args[0] === "feature/long-branch-name").args[1].help

test("a branch name that scrolls has no tooltip, while its counts keep theirs", () => {
  const { details } = setup()
  expect(branchHelp(details())).toBeUndefined()
  expect(find(details(), "loom-changes-/app").help).toContain("2 changed files")
})

test("the merge dot is centred in the slot a pull request's icon takes in other folders", () => {
  const { data, details } = setup()
  data.git.set("/app", { branch: "topic", base: "main", baseBehind: 2 })
  const dot = find(details(), "loom-merge-/app")
  expect(dot).toMatchObject({ w: 16, ml: -2, px: 0, justify: "center" })
})

test("a name that stays still shows in full in a tooltip", () => {
  const off = setup({ marquee: { enabled: false } })
  expect(branchHelp(off.details())).toBe("feature/long-branch-name")
  const { titles, details, reduce } = setup()
  const before = titles.version()
  reduce()
  expect(titles.version()).toBeGreaterThan(before)
  expect(branchHelp(details())).toBe("feature/long-branch-name")
})

test("only the lines of a row that overflow slide", () => {
  const timers = tasks()
  try {
    const { titles } = setup()
    const lines = () => [
      titles.label("row", "A short group name", { size: 14 }, 18),
      titles.label("row", "one · two · three · four", { size: 11 }, 14),
    ]
    const slides = (node) => flatten(node).some(({ args: [props] }) => props?.loop)
    const measure = (node, maxX) =>
      flatten(node)
        .find(({ args: [props] }) => props?.onScroll)
        .args[0].onScroll({ maxX })
    expect(flatten(lines()).some(({ args: [props] }) => props?.onScroll)).toBe(false)
    titles.reveal("row", true, "one · two · three · four")
    const [name, members] = lines()
    measure(name, 4096 - 40)
    measure(members, 4096 + 40)
    timers.step()
    expect(lines().map(slides)).toEqual([false, true])
    titles.reveal("row", false)
    expect(lines().map(slides)).toEqual([false, false])
    const gauge = (node) => flatten(node).find(({ args: [props] }) => props?.onScroll).args[0].key
    const before = gauge(name)
    titles.reveal("row", true, "one · two · three · four")
    expect(gauge(lines()[0])).not.toBe(before)
  } finally {
    timers.restore()
  }
})
