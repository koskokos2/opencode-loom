import { expect, test } from "bun:test"
import { existsSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pruneWorkspaces, tempDir } from "../../support/workspace"
import { createRepo } from "../../support/git-fixture"

test("cleanup removes only expired Loom captures and abandoned runs", () => {
  const base = tempDir()
  const make = (name: string, hours: number) => {
    const path = join(base, name)
    mkdirSync(path)
    const marker = join(path, ".loom-test")
    writeFileSync(marker, "")
    const date = new Date(Date.now() - hours * 3_600_000)
    utimesSync(marker, date, date)
    return path
  }
  const expired = make("loom-captures-a_bc1234", 25)
  const fresh = make("loom-captures-abc12345", 23)
  const active = make(`loom-run-${process.pid}-abc123`, 25)
  const abandoned = make("loom-run-99999999-abc123", 25)
  const unrelated = make("other", 25)
  const link = join(base, "loom-captures-abc00000")
  symlinkSync(unrelated, link, "junction")
  const unmarked = join(base, "loom-captures-abc11111")
  mkdirSync(unmarked)

  pruneWorkspaces(base)
  expect([expired, abandoned].filter(existsSync)).toEqual([])
  for (const path of [active, fresh, unrelated, link, unmarked]) expect(existsSync(path)).toBe(true)
})

test("Git fixtures use the isolated signing configuration", () => {
  expect(createRepo().git("config", "--get", "commit.gpgsign")).toBe("false")
})
