import { afterEach, expect, test } from "bun:test"
import { changelogForDialog, latestChangelogDate, longDate } from "../../support/seams"

const zone = process.env.TZ
afterEach(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

test("a day is spelled out as the same calendar day in every time zone", () => {
  process.env.TZ = "UTC"
  const inUtc = longDate("2026-03-04")
  process.env.TZ = "America/Los_Angeles"
  expect(longDate("2026-03-04")).toBe(inUtc)
  process.env.TZ = "Pacific/Kiritimati"
  expect(longDate("2026-03-04")).toBe(inUtc)
  expect(longDate("2026-03-05")).not.toBe(inUtc)
  expect(inUtc).toContain("2026")
  expect(inUtc).not.toContain("2026-03-04")
})

test("only a heading that is exactly a date counts as a day", () => {
  const markdown = "# Changelog\n\n## Unreleased\n\n## 2026-05-01 notes\n\n## 2026-04-30   \n\n## 2026-06-01\n"
  expect(latestChangelogDate(markdown)).toBe("2026-04-30")
  const text = changelogForDialog(markdown)
  expect(text).toContain("## Unreleased")
  expect(text).toContain("## 2026-05-01 notes")
  expect(text).toContain(`## ${longDate("2026-04-30")}`)
  expect(text).toContain(`## ${longDate("2026-06-01")}`)
})

test("only a leading page title is dropped", () => {
  expect(changelogForDialog("Intro\n\n# Not the title\n")).toBe("Intro\n\n# Not the title\n")
  expect(changelogForDialog("# Changelog\n\n\n- Item\n")).toBe("- Item\n")
})

test("each shortcut on a line becomes its own inline code", () => {
  expect(changelogForDialog("- Press <kbd>⌘</kbd> + <kbd>K</kbd>.\n")).toBe("- Press `⌘` + `K`.\n")
})
