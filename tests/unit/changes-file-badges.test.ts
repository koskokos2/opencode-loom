import { expect, test } from "bun:test"
import { isTestPath } from "../../src/changes-panel/file-badges"
import { badgeOf } from "../../src/pr-panel/file-badges"

test("test files are told by their language's naming, not by a word that ends in test", () => {
  for (const path of [
    "a/UserTest.java",
    "UserTests.swift",
    "PaySpec.kt",
    "HTTPTest.kt",
    "x_test.go",
    "b.Test.ts",
    "test.kt",
  ])
    expect([path, isTestPath(path)]).toEqual([path, true])
  for (const path of ["src/latest.java", "Contest.kt", "Inspec.swift", "latest.ts", "Latests.swift"])
    expect([path, isTestPath(path)]).toEqual([path, false])
})

test("the PR panel marks the same files as tests", () => {
  const orange = badgeOf("src/UserTests.swift").color
  expect(badgeOf("app/order.test.ts").color).toBe(orange)
  expect(badgeOf("src/latest.java").color).not.toBe(orange)
})
