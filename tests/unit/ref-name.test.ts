import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { encodePath, isBranchName } from "../support/seams"

test("accepts the branch names Git does", () => {
  const names = [
    ...["main", "feature/login", "deps/@scope/pkg-1.2", "fix#12", "50%+more", "café/naïve", "a&b=c", "a{b}", "a@b"],
    ...["", "@", "-rf", "a..b", "a/../b", "a b", "a\tb", "a\nb", "a\u007fb", "a:b", "a~1", "a^", "a?", "a*", "a[b"],
    ...["a\\b", "a//b", "/a", "a/", "a.", "a.lock", "a.lock/b", ".a", "a/.b", "a@{1}"],
  ]
  for (const name of names) {
    const git = spawnSync("git", ["check-ref-format", "--branch", name]).status === 0
    expect([name, isBranchName(name)]).toEqual([name, git])
  }
})
test("escapes each part of a path, keeping its slashes", () => {
  expect(encodePath("docs/read me#1?.md")).toBe("docs/read%20me%231%3F.md")
})
