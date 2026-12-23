import { expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { changelogVersion, FILES, stamp } from "../../../scripts/stamp-version"

test("the version is the newest changelog date without leading zeros", () => {
  expect(changelogVersion("# Changelog\n\n## 2027-01-05\n\n- New\n\n## 2026-12-31\n")).toBe("2027.1.5")
  expect(() => changelogVersion("# Changelog\n")).toThrow("no dated entry")
})

test("stamping changes the plugin's own version and nothing else", () => {
  const [[, json], [, toml]] = FILES
  const manifest = 'version = "0.1.0"\ncontract = "1.22"\n'
  expect(stamp(manifest, toml, "2027.1.5")).toBe('version = "2027.1.5"\ncontract = "1.22"\n')
  expect(stamp('{\n  "version": "0.1.0",\n  "private": true\n}', json, "2027.1.5")).toBe(
    '{\n  "version": "2027.1.5",\n  "private": true\n}',
  )
  expect(() => stamp("contract", toml, "2027.1.5")).toThrow("No version")
})

test("package.json and the Desktop manifest carry the changelog's version", async () => {
  const version = changelogVersion(await readFile("CHANGELOG.md", "utf8"))
  for (const [file, pattern] of FILES) {
    const text = await readFile(file, "utf8")
    expect(stamp(text, pattern, version), file).toBe(text)
  }
})
