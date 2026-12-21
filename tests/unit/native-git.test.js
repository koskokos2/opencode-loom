import { expect, test } from "bun:test"
import { sessionsIn } from "../../gui/worktrees"
import { folderCommands } from "../../gui/folder-commands"
import {
  branchOptions,
  busyInside,
  canStash,
  needsConfirmation,
  sameCheckout,
  priorities,
  statusInput,
} from "../../gui/git-model"

test("folder menus keep the 2.5 order and swap actions in place, including disabled alternatives", () => {
  const git = { openIn: { describe: () => ({ icon: "folder", label: "Open in Finder" }) } }
  const current = { branch: "topic", base: "main", baseBehind: 0, changes: 0 }
  const menu = (alt, state = current, pr) =>
    folderCommands({ services: { App: { Platform: "macos" } } }, git, "checkout", state, pr, { alt }).items
  const titles = (items) => items.map((item) => item.title ?? "-")
  expect(titles(menu(false))).toEqual([
    "Changes",
    "Review PR",
    "Reveal in Finder",
    "-",
    "Pull",
    "Push",
    "Merge main",
    "Switch branch",
    "Git activity",
    "-",
  ])
  expect(titles(menu(true))).toEqual([
    "Discard changes",
    "Copy PR link",
    "Copy path",
    "-",
    "Pull",
    "Push",
    "Rebase main",
    "Switch branch",
    "Git activity",
    "-",
  ])
  expect(menu(true)[1].enabled).toBe(false)
  expect(menu(false)[6]).toMatchObject({ enabled: false, detail: "0" })
  expect(menu(true, { ...current, branch: "main", baseBehind: 2 })[6]).toMatchObject({
    title: "Rebase origin/main",
    enabled: true,
    detail: "2",
  })
  expect(titles(menu(false, current, { branch: "topic", base: "release" }))).not.toContain("Merge main")
  expect(titles(menu(false, { branch: "main" }))).not.toContain("Merge origin/main")
  expect(menu(false).every((item) => !item.icon && !item.children)).toBe(true)
})

test("busy warnings cover the whole checkout, excluding nested and similarly named worktrees", () => {
  const projects = [{ directories: ["/app", "/app/next"] }]
  const busy = (dir, session) => busyInside(dir, projects, [{ directory: session, id: "x" }], new Set(["x"]))
  expect(busy("/app/src", "/app/tests")).toBe(true)
  expect(busy("/app", "/app/next/src")).toBe(false)
  expect(busy("/app", "/application")).toBe(false)
  expect(busy("/app/next", "/app")).toBe(false)
  expect(busy("C:\\Work", "c:/work/src")).toBe(true)
})
test("switch suggests the home branch, avoids remote duplicates and retains occupancy", () => {
  const branches = [
    { name: "main", remote: false, worktree: "/app" },
    { name: "current", remote: false },
    { name: "topic", remote: false },
    { name: "origin/current", remote: true },
    { name: "origin/other", remote: true },
    { name: "origin/topic", remote: true },
  ]
  expect(branchOptions({ branches, current: "current", home: "topic" }, "main")).toEqual([
    branches[2],
    branches[0],
    branches[4],
  ])
  expect(branchOptions({ branches, current: "current" }, "other")[0]).toEqual(branches[4])
})
test("routine Git actions run directly only for the expected checkout without agents or stashing", () => {
  const shown = { directory: "/repo", head: "1", branch: "feature", upstream: "origin/feature", base: "main" }
  for (const action of ["switch", "pull", "merge", "push"]) {
    const plan = { ...shown, action }
    expect(needsConfirmation(plan, shown, false)).toBe(false)
    expect(needsConfirmation(plan, shown, true)).toBe(action !== "push")
    expect(needsConfirmation({ ...plan, stash: true }, shown, false)).toBe(action !== "pull" && action !== "switch")
  }
  for (const action of ["discard", "rebase"]) expect(needsConfirmation({ ...shown, action }, shown, false)).toBe(true)
  for (const upstream of [undefined, "origin/main"]) {
    const plan = { ...shown, action: "rebase", upstream }
    expect(needsConfirmation(plan, plan, false)).toBe(false)
    expect(needsConfirmation({ ...plan, stash: true }, plan, false)).toBe(true)
  }
  const fork = { ...shown, action: "rebase", upstream: undefined, tracking: "fork/feature" }
  expect(needsConfirmation(fork, fork, false)).toBe(true)
  expect(needsConfirmation({ ...shown, action: "push", head: "changed" }, shown, false)).toBe(true)
  expect(needsConfirmation({ ...shown, action: "pull", branch: "new" }, shown, false)).toBe(true)
  expect(needsConfirmation({ ...shown, action: "merge", base: "next" }, shown, false)).toBe(true)
})
test("confirmations guard the checkout and only local-change failures offer one stashed retry", () => {
  const plan = { directory: "/repo", head: "1", branch: "feature", upstream: "origin/feature", action: "pull" }
  expect(sameCheckout(plan, { ...plan })).toBe(true)
  for (const field of ["directory", "head", "branch", "upstream"])
    expect(sameCheckout(plan, { ...plan, [field]: "changed" })).toBe(false)
  const blocked = "Your local changes would be overwritten by merge"
  expect(canStash(plan, blocked)).toBe(true)
  expect(canStash({ ...plan, stash: true }, blocked)).toBe(false)
  expect(canStash({ ...plan, action: "push" }, blocked)).toBe(false)
  expect(canStash(plan, "remote offline")).toBe(false)
})

test("Git checks prioritize the routed checkout and active work, with no base hint from a merged PR", () => {
  const rows = Array.from({ length: 15 }, (_, i) => ({ directory: `/repo/${i}`, idle: i + 1 }))
  rows.push({ directory: "/busy", busy: true })
  const ranks = priorities(rows, "/here", 100)
  expect(ranks.size).toBe(12)
  const prs = new Map([
    ["/here", { state: "open", branch: "one", base: "release" }],
    ["/busy", { state: "merged", base: "elsewhere" }],
  ])
  const paths = ["/busy", "/here", "/repo/1"]
  const input = statusInput(paths, ranks, prs, false)
  expect(input.priorities).toEqual({ "/busy": 1, "/here": 3, "/repo/1": 0 })
  expect(input.bases).toEqual([{ directory: "/here", branch: "one", base: "release" }])
  expect(statusInput(paths, ranks, prs, true).priorities).toEqual({ "/busy": 2, "/here": 3, "/repo/1": 2 })
})
test("deleting a worktree checks later pages and excludes siblings, archived sessions and children", async () => {
  const item = (id, directory) => ({ id, location: { directory }, projectID: "p", time: {} })
  const root = item("first", "/work")
  const server = {
    EncodeUri: encodeURIComponent,
    RequestAsync: async (_, path) => ({
      ok: true,
      json: path.includes("cursor=next")
        ? { data: [item("later", "/work/sub"), item("sibling", "/work-old")] }
        : {
            data: [
              root,
              { ...root, id: "archived", time: { archived: 5 } },
              { ...root, id: "child", parentID: "first" },
            ],
            cursor: { next: "next" },
          },
    }),
  }
  expect(await sessionsIn(server, "p", "/work")).toEqual(["first", "later"])
  root.time.busy = 8
  await expect(sessionsIn(server, "p", "/work")).rejects.toThrow("Wait for active sessions")
})
