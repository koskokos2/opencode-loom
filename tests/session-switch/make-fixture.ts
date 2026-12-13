// Builds the repository the session-switch suite runs against: a `main` base, a `feature` checkout with several
// commits and long diffs plus working-copy changes, and a `feature-b` worktree beside it with its own commits.
// Usage: bun tests/session-switch/make-fixture.ts <dir>
import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

const root = process.argv[2]
if (!root) throw new Error("usage: bun tests/session-switch/make-fixture.ts <dir>")
const main = join(root, "repo")
const other = join(root, "repo-b")

const FILES = 60
const LINES = 240

const git = (dir: string, ...argv: string[]) =>
  execFileSync("git", ["-C", dir, ...argv], { stdio: "pipe", maxBuffer: 1 << 28 }).toString()
const pathFor = (i: number) => `src/area-${i % 6}/module-${String(i).padStart(2, "0")}.ts`
const body = (i: number, version: number, churn: number) =>
  Array.from({ length: LINES }, (_, l) =>
    version > 0 && churn > 0 && l % churn === 0
      ? `  const value${l} = compute${i}(${l}, ${version}) // revised in version ${version}`
      : `  const value${l} = compute${i}(${l}) // line ${l} of module ${i}`,
  ).join("\n") + "\n"
const write = (dir: string, i: number, version: number, churn: number) => {
  const file = join(dir, pathFor(i))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, body(i, version, churn))
}

rmSync(root, { recursive: true, force: true })
mkdirSync(main, { recursive: true })
git(main, "init", "-q", "-b", "main")
git(main, "config", "user.email", "fixture@example.com")
git(main, "config", "user.name", "fixture")
for (let i = 0; i < FILES; i++) write(main, i, 0, 0)
// Functions, for the diff's sticky scope header, and a block the working copy moves, for its "moved" pills.
const SCOPED = "src/area-5/scoped.ts"
const scoped = (moveBlock: boolean) => {
  const functions = Array.from({ length: 12 }, (_, f) => [
    `export function handler${f}(input: string, count: number) {`,
    ...Array.from(
      { length: 24 },
      (_line, l) => `  const value${l} = input.slice(${l}, ${l + f}) + String(count * ${l}) // f${f} l${l}`,
    ),
    "}",
    "",
  ])
  if (moveBlock) functions.push(functions.splice(2, 1)[0])
  return functions.flat().join("\n") + "\n"
}
writeFileSync(join(main, SCOPED), scoped(false))
git(main, "add", "-A")
git(main, "commit", "-q", "-m", "Base")

// Each commit rewrites every few lines of a band of files, so "all commits" and each commit are many screens tall.
const commitBand = (dir: string, branch: string, from: number, count: number, version: number) => {
  for (let i = from; i < from + count; i++) write(dir, i % FILES, version, 6 + (i % 4))
  git(dir, "add", "-A")
  git(dir, "commit", "-q", "-m", `${branch}: revise modules ${from}-${from + count - 1}`)
}

git(main, "worktree", "add", "-q", "-b", "feature-b", other, "main")
git(main, "checkout", "-q", "-b", "feature")
for (let c = 0; c < 5; c++) commitBand(main, "feature", c * 9, 12, c + 1)
for (let c = 0; c < 3; c++) commitBand(other, "feature-b", 30 + c * 7, 10, c + 1)

// Working-copy changes: some staged, some not, and an untracked file.
for (let i = 0; i < 18; i++) write(main, i * 3, 9, 5)
git(main, "add", pathFor(0), pathFor(3), pathFor(6))
writeFileSync(join(main, "src/new-file.ts"), body(99, 0, 0))
writeFileSync(join(main, SCOPED), scoped(true))
for (let i = 0; i < 8; i++) write(other, 40 + i, 9, 4)

// A pull request's branch shaped like a real one: dozens of files from a couple of lines to several hundred, most of
// them new, in two top-level areas so the tree lists `apps/` before `packages/`.
const pr = join(root, "repo-pr")
git(main, "worktree", "add", "-q", "-b", "pr-branch", pr, "main")
const prSizes = [
  156, 2, 59, 144, 523, 97, 160, 2, 136, 13, 34, 27, 7, 575, 40, 312, 8, 220, 64, 3, 180, 450, 12, 90, 260, 5, 140, 33,
  380, 21, 75, 600, 18, 110, 4, 230, 66, 9, 170, 290, 14, 52, 345, 26, 120,
]
const prPath = (i: number) =>
  i < 13
    ? `apps/service-api/src/${["config", "controllers", "gen"][i % 3]}/part-${String(i).padStart(2, "0")}.ts`
    : `packages/core/src/${["commands", "errors", "modules", "client"][i % 4]}/part-${String(i).padStart(2, "0")}.ts`
const prFiles = prSizes.map((size, i) => {
  const path = prPath(i)
  const file = join(pr, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(
    file,
    Array.from({ length: size }, (_, l) => `export const item${i}_${l} = ${l} // pull request line ${l}`).join("\n") +
      "\n",
  )
  return path
})
// A modified file, so the change set has deletions too.
write(pr, 5, 4, 3)
git(pr, "add", "-A")
git(pr, "commit", "-q", "-m", "pr: add the service")
write(pr, 7, 5, 2)
git(pr, "add", "-A")
git(pr, "commit", "-q", "-m", "pr: revise a module")
// As in a review under way: everything before the first large file, and a few scattered further down.
const viewed = [...prFiles.slice(0, 13), prFiles[20], prFiles[33], prFiles[40], pathFor(5), pathFor(7)]

console.log(
  JSON.stringify({
    main,
    other,
    pr,
    prHead: git(pr, "rev-parse", "HEAD").trim(),
    prBase: git(pr, "rev-parse", "main").trim(),
    viewed,
  }),
)
writeFileSync(
  join(root, "fixture.json"),
  JSON.stringify({
    pr: { head: git(pr, "rev-parse", "HEAD").trim(), base: git(pr, "rev-parse", "main").trim() },
    viewed,
  }),
)
