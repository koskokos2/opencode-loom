import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/**
 * One reply of the fake `gh`. Every entry of `args` must match some argument: a plain string matches an equal argument,
 * and `/regex/flags` matches any argument the regex finds, such as `/query=.*pullRequest\(number/`. Rules are tried in
 * the order given, so put specific rules before general ones. `json` is sent as stdout after `JSON.stringify`.
 */
export type GhRule = {
  args: string[]
  stdout?: string
  json?: unknown
  stderr?: string
  code?: number
  delayMs?: number
  /** A shell command to run in the call's folder instead; its output and exit code are the reply. */
  run?: string
  /** Answers a query for pull requests by repo and number with those listed here, by `owner/repo#number`. */
  byRef?: Record<string, unknown>
}
/** One `gh` call: `stdin` is what `--input -` read, `input` what the file of `--input <file>` or `-F name=@<file>` held. */
export type GhCall = { args: string[]; cwd: string; stdin: string; input?: string }

const dir = () => {
  const value = process.env.LOOM_FAKE_GH_DIR
  if (!value) throw new Error("tests/support/preload.ts did not run: LOOM_FAKE_GH_DIR is not set")
  return value
}

/** Replaces every rule and forgets earlier calls. */
export function fakeGh(rules: GhRule[]) {
  const written = rules.map(({ json, ...rule }) =>
    json === undefined ? rule : { ...rule, stdout: JSON.stringify(json) },
  )
  writeFileSync(join(dir(), "rules.json"), JSON.stringify(written))
  rmSync(join(dir(), "calls.jsonl"), { force: true })
}

/** Removes every rule, so any `gh` call fails, and forgets earlier calls. */
export const resetGh = () => fakeGh([])

/** Every `gh` call since the rules were last set, oldest first. */
export function ghCalls(): GhCall[] {
  const file = join(dir(), "calls.jsonl")
  if (!existsSync(file)) return []
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as GhCall)
}

/** The `query=` argument of a `gh api graphql` call, or undefined for other calls. */
export const graphqlQuery = (call: GhCall) => call.args.find((arg) => arg.startsWith("query="))?.slice("query=".length)
