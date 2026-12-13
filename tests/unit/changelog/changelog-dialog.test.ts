import { expect, test } from "bun:test"
import { changelogForDialog, latestChangelogDate } from "../../support/seams"

const sample = `# Changelog

Intro.

## 2026-03-04

- Press <kbd>⌘K</kbd> to search.

## 2026-03-01

- Older.
`

test("the latest update is the first dated heading", () => {
  expect(latestChangelogDate(sample)).toBe("2026-03-04")
  expect(latestChangelogDate("# Changelog\n\nNothing yet.\n")).toBeUndefined()
})

test("the dialog copy drops the title, spells out dates and keeps shortcuts readable", () => {
  const text = changelogForDialog(sample)
  expect(text.startsWith("Intro.")).toBe(true)
  expect(text).not.toContain("## 2026-03-04")
  expect(text).toMatch(/^## .*2026/m)
  expect(text).toContain("`⌘K`")
})
