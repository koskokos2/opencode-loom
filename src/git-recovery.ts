export function plainGitOutput(output: string): string {
  // oxlint-disable-next-line no-control-regex -- matching ESC is the point: this strips ANSI escape sequences
  return output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
}

/**
 * One short line for a toast: git's first `fatal:` or `error:` reason, else the output's last line. Hook and gh
 * output can run to hundreds of lines, which belong in a scrolling view rather than the toast.
 */
export function failureHeadline(output: string, max = 160): string {
  const lines = plainGitOutput(output)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.slice(line.lastIndexOf("\r") + 1).trim())
    .filter(Boolean)
  const reason = lines.find((line) => /^(fatal|error):/i.test(line))?.replace(/^(fatal|error):\s*/i, "")
  const line = reason ? reason.charAt(0).toUpperCase() + reason.slice(1) : (lines.at(-1) ?? "")
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

/** How Loom pushes the checked-out branch, as told to an agent recovering a failed push. */
export const PUSH_COMMAND =
  "git push --progress (with -c push.default=upstream when the branch tracks a differently named branch)"

export function commitHookFailed(output: string): boolean {
  // Git has no distinct exit code for hook rejection; require output that identifies a failed hook.
  const text = plainGitOutput(output)
  return (
    /\b(?:pre-commit|(?:prepare-)?commit-msg) (?:hook|script) (?:failed|rejected)\b/i.test(text) ||
    /\.{2,}Failed[ \t]*\r?\n[ \t]*- hook id: \S/i.test(text) ||
    // A hook script that errors before reporting leaves only the shell's diagnostic, prefixed with its own path.
    /^[ \t]*\S*\/(?:pre-commit|(?:prepare-)?commit-msg):[ \t]/m.test(text)
  )
}

/** The folder's git status as Loom last read it, before the action ran. */
export type FailureState = {
  branch?: string
  head?: string
  upstream?: string
  tracking?: string
  ahead?: number
  behind?: number
  base?: string
  baseBehind?: number
  changes?: number
  unstaged?: number
}

export type FailurePr = {
  repo: string
  number: number
  title?: string
  url?: string
  branch?: string
  base?: string
  headSha?: string
}

/**
 * What an agent asked to recover a failed action gets: the action, where and when it ran, the state before it, and
 * the output. The prompt names the action; this lets the agent compare it with how things are now.
 */
export type FailureReport = {
  /** What the user asked for, phrased to follow "I asked Loom to". */
  action: string
  /** The Loom control that started it. */
  source: string
  directory: string
  at: number
  state?: FailureState
  pr?: FailurePr
  /** Inputs that shaped the action, such as the files, the commit message or the comment text. */
  details?: { label: string; text: string }[]
  command?: string
  output: string
}

const counts = (state: FailureState) => {
  const parts = [
    state.ahead !== undefined ? `${state.ahead} ahead` : "",
    state.behind !== undefined ? `${state.behind} behind` : "",
  ].filter(Boolean)
  return parts.length ? ` (${parts.join(", ")})` : ""
}

export function failureReportText(report: FailureReport): string {
  const lines = [
    `Action: ${report.action}`,
    `Started from: ${report.source}`,
    `When: ${new Date(report.at).toISOString()}`,
    `Folder: ${report.directory}`,
  ]
  const state = report.state
  if (state) {
    lines.push("", "Git state just before, as Loom last read it:")
    lines.push(`- ${state.branch ? `Branch ${state.branch}` : "Detached HEAD"}${state.head ? ` at ${state.head}` : ""}`)
    const upstream = state.upstream ?? state.tracking
    if (upstream) lines.push(`- Upstream ${upstream}${counts(state)}`)
    else if (state.branch) lines.push("- No upstream")
    if (state.base)
      lines.push(`- Base ${state.base}${state.baseBehind ? `, ${state.baseBehind} commits behind it` : ""}`)
    if (state.changes !== undefined)
      lines.push(
        `- Uncommitted changes: ${
          state.changes === 0
            ? "none"
            : `${state.changes} files${state.unstaged !== undefined ? `, ${state.unstaged} with unstaged changes` : ""}`
        }`,
      )
  }
  const pr = report.pr
  if (pr) {
    lines.push("", `Pull request: ${pr.repo}#${pr.number}${pr.title ? ` "${pr.title}"` : ""}`)
    if (pr.branch || pr.base) lines.push(`- ${pr.branch ?? "?"} → ${pr.base ?? "?"}`)
    if (pr.headSha) lines.push(`- Latest commit on GitHub: ${pr.headSha}`)
    if (pr.url) lines.push(`- ${pr.url}`)
  }
  for (const detail of report.details ?? []) {
    const text = detail.text.trim()
    if (!text) continue
    lines.push("", text.includes("\n") ? `${detail.label}:\n${text}` : `${detail.label}: ${text}`)
  }
  if (report.command) lines.push("", `Command: ${report.command}`)
  lines.push("", "Output:", plainGitOutput(report.output).trim() || "(none)")
  return lines.join("\n")
}
