import { plainGitOutput } from "../../git-recovery"
import type { GitResult } from "../../rpc/git-types"
import type { GuiContext } from "../plugin-context"
import type { GitAction } from "../pr-types"

export type GitSummaryDeps = {
  ctx: GuiContext
}

export function createGitSummary(deps: GitSummaryDeps) {
  const { ctx } = deps
  const terminalText = (raw: string) =>
    plainGitOutput(raw)
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((line) => line.slice(line.lastIndexOf("\r") + 1))
      .join("\n")
      .trim()

  // Turns git's output into one line a person can read at a glance.
  const gitSummary = (action: GitAction, result: GitResult, target?: string) => {
    const text = terminalText(result.output)
    if (!result.ok) {
      const reason = text
        .split("\n")
        .find((line) => /^(fatal:|error:|CONFLICT\b)/.test(line))
        ?.replace(/^(fatal|error):\s*/, "")
      return reason ? reason.charAt(0).toUpperCase() + reason.slice(1) : ctx.t("git.failedGeneric")
    }
    if (action === "merge" && result.stashBackup) return ctx.t("git.mergedWithBackup", { base: target ?? "" })
    if (action === "merge")
      return /Already up.to.date/i.test(text) ? ctx.t("git.upToDate") : ctx.t("git.mergedBase", { base: target ?? "" })
    if (action === "rebase" && result.stashBackup) return ctx.t("git.rebasedWithBackup", { base: target ?? "" })
    if (action === "rebase")
      return /up.to.date/i.test(text) ? ctx.t("git.upToDate") : ctx.t("git.rebasedBase", { base: target ?? "" })
    if (action === "pull") {
      if (result.stashBackup) return ctx.t("git.pulledWithBackup")
      if (/Already up.to.date/i.test(text)) return ctx.t("git.upToDate")
      const changed = /(\d+) files? changed/.exec(text)
      return changed ? ctx.plural("git.pulledFiles", Number(changed[1])) : ctx.t("git.pulled")
    }
    if (action === "push") {
      if (/Everything up-to-date/i.test(text)) return ctx.t("git.upToDate")
      const ref = /->\s+(\S+)/.exec(text)?.[1]
      return ref ? ctx.t("git.pushedTo", { ref }) : ctx.t("git.pushed")
    }
    if (result.stashBackup) return ctx.t("git.switchedWithBackup", { branch: target ?? "" })
    return ctx.t("git.switchedTo", { branch: target ?? "" })
  }

  const lastLine = (raw: string) => terminalText(raw).split("\n").filter(Boolean).at(-1) ?? ""

  // One git action per folder: asking for another while one runs, maybe with its dialog in the background, brings
  // that one back instead. "preparing" holds the folder while an action is still asking which branch or confirming.
  const gitRuns = new Map<string, { reveal: () => void } | "preparing">()
  const prepareGit = async (directory: string, steps: () => Promise<void>) => {
    const existing = gitRuns.get(directory)
    if (existing) {
      if (existing !== "preparing") existing.reveal()
      return
    }
    gitRuns.set(directory, "preparing")
    try {
      await steps()
    } finally {
      if (gitRuns.get(directory) === "preparing") gitRuns.delete(directory)
    }
  }
  return { gitRuns, gitSummary, lastLine, prepareGit, terminalText }
}
