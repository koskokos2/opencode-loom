import { describe, expect, test } from "bun:test"
import {
  addGroup,
  addToGroup,
  defaultGroupName,
  groupOf,
  groupSuggestions,
  nextGroupColor,
  pruneGroups,
  removeGroup,
  updateGroup,
  withKnownColors,
  withoutMembers,
  wordsMatch,
  type FolderGroup,
  type GroupColor,
} from "../../support/seams"

const group = (id: string, members: string[], color: GroupColor = "purple"): FolderGroup => ({
  id,
  name: id,
  color,
  members,
  created: 0,
})

describe("folder groups", () => {
  test("a folder belongs to one group at a time", () => {
    const list = addGroup([group("a", ["/x", "/y"])], group("b", ["/y", "/z"]))
    expect(list.map((item) => [item.id, item.members])).toEqual([
      ["a", ["/x"]],
      ["b", ["/y", "/z"]],
    ])
  })

  test("adding to a group moves the folder and deletes a group left empty", () => {
    const list = addToGroup([group("a", ["/x"]), group("b", ["/y"])], "b", ["/x"])
    expect(list).toEqual([group("b", ["/y", "/x"])])
  })

  test("a group with one member stays and one with none is deleted", () => {
    expect(withoutMembers([group("a", ["/x", "/y"])], ["/y"])).toEqual([group("a", ["/x"])])
    expect(withoutMembers([group("a", ["/x"])], ["/x"])).toEqual([])
  })

  test("pruning drops folders that no longer exist", () => {
    const list = pruneGroups([group("a", ["/x", "/gone"]), group("b", ["/gone-too"])], (dir) => !dir.includes("gone"))
    expect(list).toEqual([group("a", ["/x"])])
  })

  test("updates or removes one group and finds a folder's group", () => {
    const list = [group("a", ["/x"]), group("b", ["/y"])]
    expect(updateGroup(list, "b", { name: "Payments", color: "green" })).toEqual([
      group("a", ["/x"]),
      { ...group("b", ["/y"], "green"), name: "Payments" },
    ])
    expect(removeGroup(list, "a")).toEqual([group("b", ["/y"])])
    expect(groupOf(list, "/y")?.id).toBe("b")
    expect(groupOf(list, "/z")).toBeUndefined()
  })

  test("names a group after the shared branch without its prefix", () => {
    expect(defaultGroupName(["feat/partial-refunds", "feat/partial-refunds"], "web-app")).toBe("partial-refunds")
    expect(defaultGroupName(["refunds", "refunds"], "web-app")).toBe("refunds")
    expect(defaultGroupName(["feat/a", "feat/b"], "web-app")).toBe("web-app")
    expect(defaultGroupName([undefined], "web-app")).toBe("web-app")
  })

  test("picks an unused colour first", () => {
    expect(nextGroupColor([])).toBe("purple")
    expect(nextGroupColor([group("a", [], "purple"), group("b", [], "pink")])).toBe("green")
  })

  test("suggests a branch shared across repos, skipping default, grouped and dismissed branches", () => {
    const folders = [
      { directory: "/web-refunds", repo: "web", branch: "feat/refunds", base: "main" },
      { directory: "/api-refunds", repo: "api", branch: "feat/refunds", base: "main" },
      { directory: "/web", repo: "web", branch: "main", base: "main" },
      { directory: "/api", repo: "api", branch: "main", base: "main" },
      { directory: "/web-dev", repo: "web", branch: "develop", base: "develop" },
      { directory: "/api-dev", repo: "api", branch: "develop", base: "main" },
      { directory: "/web-fx", repo: "web", branch: "fix/fx" },
      { directory: "/web-fx-2", repo: "web", branch: "fix/fx" },
    ]
    expect(groupSuggestions(folders, [], [])).toEqual([
      { branch: "feat/refunds", directories: ["/web-refunds", "/api-refunds"] },
    ])
    expect(groupSuggestions(folders, [], ["feat/refunds"])).toEqual([])
    expect(groupSuggestions(folders, [group("g", ["/api-refunds"])], [])).toEqual([])
  })

  test("skips worktree base branches that track the default branch", () => {
    const folders = [
      { directory: "/web-alpha", repo: "web", branch: "worktree/alpha", upstream: "origin/main" },
      { directory: "/api-alpha", repo: "api", branch: "worktree/alpha", upstream: "origin/main" },
      { directory: "/web-beta", repo: "web", branch: "worktree/beta", upstream: "origin/master" },
      { directory: "/api-beta", repo: "api", branch: "worktree/beta", upstream: "origin/master" },
      { directory: "/web-pay", repo: "web", branch: "feat/pay", base: "main", upstream: "origin/feat/pay" },
      { directory: "/api-pay", repo: "api", branch: "feat/pay", base: "main", upstream: "origin/feat/pay" },
    ]
    expect(groupSuggestions(folders, [], [])).toEqual([{ branch: "feat/pay", directories: ["/web-pay", "/api-pay"] }])
  })

  test("matches words from their start", () => {
    expect(wordsMatch("team group people", "team")).toBe(true)
    expect(wordsMatch("kettle steam", "team")).toBe(false)
    expect(wordsMatch("tech debt explosive", "tech de")).toBe(true)
  })

  test("a group saved with a colour no longer offered takes a free one", () => {
    const groups = [
      { id: "a", name: "a", color: "purple", members: [], created: 1 },
      { id: "b", name: "b", color: "retired", members: [], created: 2 },
    ]
    expect(withKnownColors(groups).map((entry) => entry.color)).toEqual(["purple", "pink"])
    const valid = groups.slice(0, 1)
    expect<unknown>(withKnownColors(valid)).toBe(valid)
  })
})
