import { execFile } from "node:child_process"
import { Schema } from "effect"
import { decode, decodeJson } from "../decode"
import type { GitResult } from "../rpc/git-types"
import { UNCONFIRMED } from "./unconfirmed"

const TIMEOUT_MS = 30_000
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", NO_COLOR: "1" }

/** `stopped` marks a `gh` that was ended, such as by the timeout, before it said how the request went. */
export type Output = { code: number | string; stdout: string; stderr: string; stopped?: boolean }

export const run = (command: string, args: string[], maxBuffer = 8 * 1024 * 1024) =>
  new Promise<Output>((resolve) => {
    execFile(
      command,
      args,
      { timeout: TIMEOUT_MS, maxBuffer, env: ENV, windowsHide: true },
      (error, stdout, stderr) => {
        const code = error ? (error.code ?? 1) : 0
        const stopped = !!error && (!!error.killed || !!error.signal)
        resolve({ code, stdout, stderr, ...(stopped ? { stopped } : {}) })
      },
    )
  })

export const UNEXPECTED_OUTPUT = "Unexpected response from GitHub CLI"
/**
 * `gh`'s JSON output decoded with `schema`, or undefined when it isn't JSON (such as an HTML error page from a proxy)
 * or doesn't have the shape the schema describes.
 */
export const parseOutput = <T>(schema: Schema.ConstraintDecoder<T>, stdout: string): T | undefined =>
  decodeJson(schema, stdout)

const ErrorReply = Schema.Struct({
  message: Schema.optional(Schema.String),
  errors: Schema.optional(Schema.Array(Schema.Unknown)),
})
const ReplyError = Schema.Struct({ message: Schema.String })
/**
 * What `gh` and GitHub say went wrong. A failed query can still print the data it did get, where a title or a comment
 * may hold any words, so tell one failure from another by this rather than by the whole output.
 */
export const failureText = ({ stderr, stdout }: Output) => {
  const reply = parseOutput(ErrorReply, stdout)
  const errors = (reply?.errors ?? []).map((error) => decode(ReplyError, error)?.message)
  return [stderr.trim(), reply?.message, ...errors].filter(Boolean).join("\n")
}

const LOGGED_OUT = /gh auth login|not logged in|authentication|HTTP 401|bad credentials/i
// GitHub quotes the repository, branch or person it couldn't find, whose name can hold those words too.
const QUOTED_NAME = /'[\w./-]+'/g
/** Whether `gh` failed for want of a valid sign-in. */
export const isLoggedOut = (output: Output) => LOGGED_OUT.test(failureText(output).replace(QUOTED_NAME, ""))

export const REPO_NAME = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

export const ghResult = (output: Output, fallback: string): GitResult =>
  output.code === 0
    ? { ok: true, output: "" }
    : { ok: false, output: `${output.stderr}\n${output.stdout}`.trim() || fallback }

// Failures to connect, a proxy's refusal to, and the read some commands make before they write, as `gh run rerun` does.
const UNSENT =
  /dial (?:tcp|unix)|proxyconnect|socks connect|error connecting to|TLS handshake|x509:|tls: (?:handshake failure|protocol version)|failed to verify certificate|HTTP response to HTTPS client|(?:^|: )Get "https?:|failed to get (?:run|job):|": (?:Proxy Authentication Required|Forbidden|Bad Gateway|Service Unavailable|Gateway Time-?out)\s*$/im
// `gh` names the request, at times after what it was doing, only when it got no reply, whatever broke the connection.
const LOST =
  /(?:^|: )(?:Post|Put|Patch|Delete) "https?:|HTTP 5\d\d\b|unexpected end of JSON input|may be the result of a timeout|\bEOF\b|connection reset|broken pipe|i\/o timeout|Client\.Timeout|deadline exceeded|stream error/im
/** Whether a write may have reached GitHub although `gh` didn't hear back. */
export const unanswered = ({ code, stderr, stopped }: Output) =>
  code !== 0 && (!!stopped || (LOST.test(stderr) && !UNSENT.test(stderr)))

/** `ghResult` for a write, which says so when its outcome is unknown instead of reporting a failure. */
export const writeResult = (output: Output, fallback: string, unknown = UNCONFIRMED): GitResult =>
  unanswered(output) ? { ok: false, output: unknown } : ghResult(output, fallback)

export const COMMIT_SHA = /^[0-9a-f]{40}$/

export async function rateLimit(): Promise<{ rate?: { remaining: number; limit: number } }> {
  const result = await run("gh", ["api", "rate_limit", "--jq", ".resources.core"])
  const rate =
    result.code === 0
      ? parseOutput(Schema.Struct({ remaining: Schema.Number, limit: Schema.Number }), result.stdout)
      : undefined
  return rate ? { rate } : {}
}
