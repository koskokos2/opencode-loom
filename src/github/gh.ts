import { execFile } from "node:child_process"
import { Schema } from "effect"
import { decodeJson } from "../decode"
import type { GitResult } from "../rpc/git-types"

const TIMEOUT_MS = 30_000
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", NO_COLOR: "1" }

export type Output = { code: number | string; stdout: string; stderr: string }

export const run = (command: string, args: string[], maxBuffer = 8 * 1024 * 1024) =>
  new Promise<Output>((resolve) => {
    execFile(
      command,
      args,
      { timeout: TIMEOUT_MS, maxBuffer, env: ENV, windowsHide: true },
      (error, stdout, stderr) => {
        const code = error ? (error.code ?? 1) : 0
        resolve({ code, stdout, stderr })
      },
    )
  })

export const UNEXPECTED_OUTPUT = "Unexpected response from GitHub CLI"
// What `gh` prints when it has no valid sign-in.
export const LOGGED_OUT = /gh auth login|not logged in|authentication|HTTP 401|bad credentials/i
/**
 * `gh`'s JSON output decoded with `schema`, or undefined when it isn't JSON (such as an HTML error page from a proxy)
 * or doesn't have the shape the schema describes.
 */
export const parseOutput = <T>(schema: Schema.ConstraintDecoder<T>, stdout: string): T | undefined =>
  decodeJson(schema, stdout)

export const REPO_NAME = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

export const ghResult = (output: Output, fallback: string): GitResult =>
  output.code === 0
    ? { ok: true, output: "" }
    : { ok: false, output: `${output.stderr}\n${output.stdout}`.trim() || fallback }

export const COMMIT_SHA = /^[0-9a-f]{40}$/

export async function rateLimit(): Promise<{ rate?: { remaining: number; limit: number } }> {
  const result = await run("gh", ["api", "rate_limit", "--jq", ".resources.core"])
  const rate =
    result.code === 0
      ? parseOutput(Schema.Struct({ remaining: Schema.Number, limit: Schema.Number }), result.stdout)
      : undefined
  return rate ? { rate } : {}
}
