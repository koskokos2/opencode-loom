import { readFile, writeFile } from "node:fs/promises"

/** The newest changelog date as a version. Semver allows no leading zeros. */
export function changelogVersion(changelog: string) {
  const date = /^## (\d{4})-(\d{2})-(\d{2})$/m.exec(changelog)
  if (!date) throw new Error("CHANGELOG.md has no dated entry")
  return date.slice(1).map(Number).join(".")
}

/** Replaces the first match of `pattern`, whose groups surround the version. */
export function stamp(text: string, pattern: RegExp, version: string) {
  if (!pattern.test(text)) throw new Error(`No version matches ${pattern}`)
  return text.replace(pattern, (_, before: string, after: string) => before + version + after)
}

export const FILES = [
  ["package.json", /^( {2}"version": ")[^"]*(")/m],
  ["gui/plugin.toml", /^(version = ")[^"]*(")/m],
] as const

if (import.meta.main) {
  const version = changelogVersion(await readFile("CHANGELOG.md", "utf8"))
  for (const [file, pattern] of FILES) {
    const text = await readFile(file, "utf8")
    const next = stamp(text, pattern, version)
    // The dev watcher and Desktop reload when these files are written.
    if (next !== text) await writeFile(file, next)
  }
}
