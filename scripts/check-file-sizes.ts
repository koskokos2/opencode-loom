// Keeps source files from growing past 800 lines. Files already over it are listed in
// scripts/file-size-baseline.json with the size they had when listed, and may shrink but not grow; a listed file that
// gets under 800 lines must come off the list. oxlint's max-lines rule checks TypeScript files the same way, so the
// TypeScript files listed here must match its override in .oxlintrc.json; this script also covers CSS, which oxlint
// doesn't read.
//
//   bun scripts/check-file-sizes.ts           check
//   bun scripts/check-file-sizes.ts --update  lower the baseline to files' current sizes after a split
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const MAX_LINES = 800
const BASELINE = "scripts/file-size-baseline.json"
const ROOTS = ["src", "tests"]
const CHECKED = /\.(ts|tsx|css)$/
// Generated or data files with their own oxlint exemption.
const EXEMPT = new Set(["src/icons/group/catalog.ts"])

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (entry === "node_modules" || entry.startsWith(".")) return []
    return statSync(path).isDirectory() ? files(path) : CHECKED.test(entry) ? [path] : []
  })
// Counted as `wc -l` does, which is close to how oxlint counts.
const lines = (path: string) => readFileSync(path, "utf8").split("\n").length - 1

const baseline = JSON.parse(readFileSync(BASELINE, "utf8")) as Partial<Record<string, number>>
const sizes = new Map(ROOTS.flatMap(files).map((path) => [path, lines(path)]))
const problems: string[] = []

for (const [path, size] of sizes) {
  if (EXEMPT.has(path)) continue
  const allowed = baseline[path]
  if (allowed === undefined && size > MAX_LINES)
    problems.push(`${path} has ${size} lines, over ${MAX_LINES}. Split it by job, or put new code in a new module.`)
  if (allowed !== undefined && size > allowed)
    problems.push(`${path} grew to ${size} lines; it's pending a split and may not grow past ${allowed}.`)
  if (allowed !== undefined && size <= MAX_LINES)
    problems.push(`${path} is down to ${size} lines. Take it off ${BASELINE} and .oxlintrc.json's max-lines override.`)
}
for (const path of Object.keys(baseline))
  if (!sizes.has(path)) problems.push(`${path} no longer exists. Take it off ${BASELINE}.`)

// The TypeScript files listed must be the ones oxlint exempts, or one of the two checks is silently off.
const oxlint = JSON.parse(readFileSync(".oxlintrc.json", "utf8")) as {
  overrides: { files: string[]; rules: Record<string, unknown> }[]
}
const exempted = new Set(
  oxlint.overrides.filter((o) => o.rules["max-lines"] === "off").flatMap((o) => o.files.filter((f) => !EXEMPT.has(f))),
)
const listedTs = Object.keys(baseline).filter((path) => !path.endsWith(".css"))
for (const path of listedTs)
  if (!exempted.has(path)) problems.push(`${path} is in ${BASELINE} but not in .oxlintrc.json's max-lines override.`)
for (const path of exempted)
  if (!baseline[path] && sizes.has(path))
    problems.push(`${path} is exempt from max-lines in .oxlintrc.json but not in ${BASELINE}.`)

if (process.argv.includes("--update")) {
  const next = Object.fromEntries(
    Object.entries(baseline)
      .filter(([path]) => (sizes.get(path) ?? 0) > MAX_LINES)
      .map(([path, allowed]) => [path, Math.min(allowed, sizes.get(path) ?? allowed)]),
  )
  writeFileSync(BASELINE, `${JSON.stringify(next, null, 2)}\n`)
  console.log(`Updated ${BASELINE}.`)
} else if (problems.length) {
  for (const problem of problems) console.error(problem)
  process.exit(1)
}
