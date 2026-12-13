import { execFileSync } from "node:child_process"
import { createRepo, type Repo } from "../../support/git-fixture"
import { parsePatch, type DiffLine } from "../../support/seams"

/** Builds hunk-only patch text from `+`/`-`/` ` prefixed lines under one `@@` header. */
export const hunk = (header: string, ...body: string[]) => [header, ...body].join("\n")

/** Diff lines from a compact description: `+text`, `-text`, ` text`, numbered from line 1 on both sides. */
export function linesOf(...body: string[]): DiffLine[] {
  const oldCount = body.filter((line) => !line.startsWith("+")).length
  const newCount = body.filter((line) => !line.startsWith("-")).length
  return parsePatch(hunk(`@@ -1,${oldCount} +1,${newCount} @@`, ...body))
}

/** Runs git with `input` on stdin; returns untrimmed stdout and throws with stderr on failure. */
export const gitRaw = (directory: string, args: string[], input?: string) =>
  execFileSync("git", ["-C", directory, ...args], { encoding: "utf8", stdio: "pipe", input })

export type Scenario = { repo: Repo; file: string; patch: string; lines: DiffLine[] }

type ScenarioOptions = { file?: string; context?: string }

/**
 * A repository holding `before` committed and `after` in the worktree, with the worktree diff git reports. The default
 * context matches the compact diff the changes panel shows.
 */
export function unstagedScenario(before: string, after: string, options: ScenarioOptions = {}): Scenario {
  const file = options.file ?? "src/app.ts"
  const repo = createRepo({ files: { [file]: before }, name: "partial" })
  repo.write(file, after)
  const patch = gitRaw(repo.dir, ["diff", options.context ?? "-U20", "--", file])
  return { repo, file, patch, lines: parsePatch(patch) }
}

/** A repository holding `before` committed and `after` staged, with the staged diff git reports. */
export function stagedScenario(before: string, after: string, options: ScenarioOptions = {}): Scenario {
  const scenario = unstagedScenario(before, after, options)
  scenario.repo.git("add", "--", scenario.file)
  const patch = gitRaw(scenario.repo.dir, ["diff", "--cached", options.context ?? "-U20", "--", scenario.file])
  return { ...scenario, patch, lines: parsePatch(patch) }
}

export const indexContent = (repo: Repo, file: string) => gitRaw(repo.dir, ["show", `:${file}`])

/** Indices of the changed lines whose text satisfies `match`. */
export const pick = (lines: readonly DiffLine[], match: (line: DiffLine) => boolean) =>
  new Set(lines.flatMap((line, index) => (line.kind !== "context" && match(line) ? [index] : [])))
