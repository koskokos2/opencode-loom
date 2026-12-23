import type { Context, IconName } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import type { PromptKey, PromptVars } from "../../prompts"
import type { PrCheck, PrConversationComment, ReviewThread } from "../../rpc/github-types"
import type { PrPanelDeps } from "../deps"
import { firstLine } from "../first-line"
import { inRepo, onPrBranch } from "../pr-branch"
import { handles, threadText } from "../thread-text"
import type { Details, PrTarget } from "../types"
import { clicked } from "./clicked"

export type AskAgentDeps = {
  copiedPath: Accessor<string | undefined>
  ctx: Context
  deps: PrPanelDeps
  markThreadsSeen: (threads: readonly ReviewThread[]) => void
  props: { sessionID: string; directory: string; pr?: PrTarget; tabKey?: string }
  setCopiedBranch: Setter<boolean>
  setCopiedPath: Setter<string | undefined>
}

export function createAskAgent(input: AskAgentDeps) {
  const { copiedPath, ctx, deps, markThreadsSeen, props, setCopiedBranch, setCopiedPath } = input
  const composer = () => ctx.screen.current()?.composer
  const canAsk = () => !!composer()?.delivery() && !!composer()?.quotable()
  // Attaching only fills the message box, so it doesn't need the session to accept a message right now.
  const canAttach = () => !!composer()?.quotable()

  // The composer queues prompts while the agent is busy, so a double-click would ask the agent to do the work twice.
  let lastSent: { key: string; at: number } | undefined
  const sendQuote = (
    currentPr: Details,
    text: string,
    comment: string,
    icon: IconName = "comment",
    subject?: string,
  ) => {
    const box = composer()
    if (!box) return
    const key = `${currentPr.repo}#${currentPr.number}\n${comment}\n${text}`
    const now = Date.now()
    if (lastSent && lastSent.key === key && now - lastSent.at < 1500) return
    lastSent = { key, at: now }
    // Leaves full width so the conversation is visible when the agent replies.
    deps.exitFullWidth?.(props.sessionID)
    const commentID = `${ctx.id}:pr-${currentPr.number}-${Date.now()}`
    box.attach({
      type: "quote",
      commentID,
      text,
      comment,
      source: {
        label: `#${currentPr.number}`,
        icon,
        subject: subject ?? `pull request ${currentPr.repo}#${currentPr.number}`,
      },
    })
    box.send(commentID)
  }

  // Quotes a thread or comment into the message box without a prompt or sending, so the user writes their own.
  const attachQuote = (currentPr: Details, text: string, target: string) => {
    const box = composer()
    if (!box) return
    deps.exitFullWidth?.(props.sessionID)
    box.attach({
      type: "quote",
      commentID: `${ctx.id}:pr-${currentPr.number}-${Date.now()}`,
      text,
      comment: "",
      source: {
        label: `#${currentPr.number}`,
        icon: "comment",
        subject: `pull request ${currentPr.repo}#${currentPr.number}`,
      },
    })
    box.focus()
    ctx.toast.show({ title: ctx.t("pr.attached", { target }) })
  }
  const prHeader = (currentPr: Details) =>
    `${currentPr.repo}#${currentPr.number}: ${currentPr.title} (${currentPr.branch} → ${currentPr.base}, ${currentPr.url})`
  const attachThread = (currentPr: Details, thread: ReviewThread) => {
    markThreadsSeen([thread])
    attachQuote(
      currentPr,
      `${prHeader(currentPr)}\n\n---\n\n${threadText(thread)}`,
      `${thread.path.split("/").pop()}${thread.line ? `:${thread.line}` : ""}`,
    )
  }
  const attachConversation = (currentPr: Details, comment: PrConversationComment) => {
    const label = comment.role ? ` (${comment.role})` : ""
    attachQuote(
      currentPr,
      `${prHeader(currentPr)}\n\n@${comment.author}${label} (${comment.url}):\n${comment.body.trim()}`,
      `@${comment.author}`,
    )
  }

  // A prompt that ends in a push, naming the branch as checked out: a fork's PR is checked out under its owner's
  // prefix, and that branch tracks the fork's branch under another name, which a plain `git push` refuses.
  const pushPrompt = (currentPr: Details, key: PromptKey, vars: PromptVars = {}) => {
    const current = deps.branchOf(props.directory)
    const branch = current && current === currentPr.localBranch ? current : currentPr.branch
    const text = deps.prompt(key, { ...vars, branch })
    const { tracking, pushes } = deps.gitStateOf(props.directory) ?? {}
    if (pushes === "" && currentPr.fork && current === currentPr.branch) {
      const owner = currentPr.localBranch.slice(0, -currentPr.branch.length - 1)
      return `${text}\n\n${ctx.t("pr.forkPushByName", { head: currentPr.branch, owner })}`
    }
    if (!tracking || current !== branch) return text
    const split = tracking.indexOf(":")
    const head = tracking.slice(split + 1)
    if (head === branch) return text
    return `${text}\n\n${ctx.t("pr.forkPushNote", { branch, head, repo: tracking.slice(0, split) })}`
  }

  // The folder's remotes are read when asked, as they can change. Without an answer, only a fork's PR on a branch the
  // base repository may also have is refused.
  const onOwnBranch = async (currentPr: Details) => {
    const { directory } = props
    const found = await deps
      .rpc()
      ?.githubFolderRepos({ directories: [directory] })
      .catch(() => undefined)
    const origin = found?.repos[directory]
    const repos = [...(origin ? [origin] : []), ...(found?.remotes[directory] ?? [])]
    if (repos.length > 0 && !repos.some((repo) => inRepo(currentPr, repo))) return false
    return onPrBranch(currentPr, { ...deps.gitStateOf(directory), branch: deps.branchOf(directory) }, origin)
  }
  // Asks the agent for work it pushes, which only reaches the PR from the PR's own branch.
  const sendFix = async (
    shown: Details,
    text: string,
    key: PromptKey,
    icon: IconName,
    vars?: PromptVars,
    sent?: () => void,
  ) => {
    const currentPr = clicked(shown)
    const { sessionID, directory } = props
    const allowed = await onOwnBranch(currentPr)
    if (props.sessionID !== sessionID || props.directory !== directory) return
    if (!allowed) {
      ctx.toast.show({ variant: "error", title: ctx.t("pr.fixNeedsCheckout") })
      return
    }
    sent?.()
    sendQuote(currentPr, text, pushPrompt(currentPr, key, vars), icon)
  }

  const ask = (currentPr: Details, threads: readonly ReviewThread[], mode: "assess" | "fix" = "assess") => {
    if (threads.length === 0) return
    const text = [
      prHeader(currentPr),
      ...threads.map((thread) =>
        mode === "fix" ? `${threadText(thread)}\n\n${handles(currentPr, thread)}` : threadText(thread),
      ),
    ].join("\n\n---\n\n")
    if (mode === "fix") {
      const asked = threads.map(clicked)
      void sendFix(currentPr, text, "pr.fixPrompt", "comment", undefined, () => markThreadsSeen(asked))
      return
    }
    markThreadsSeen(threads)
    sendQuote(currentPr, text, deps.prompt("pr.askPrompt"))
  }

  const askConversation = (currentPr: Details, comment: PrConversationComment, mode: "assess" | "fix") => {
    const label = comment.role ? ` (${comment.role})` : ""
    const text = `${prHeader(currentPr)}\n\n@${comment.author}${label} (${comment.url}):\n${comment.body.trim()}`
    if (mode === "fix") void sendFix(currentPr, text, "pr.fixPrompt", "edit")
    else sendQuote(currentPr, text, deps.prompt("pr.askPrompt"))
  }

  const fixCi = (currentPr: Details, failing: readonly PrCheck[]) => {
    if (failing.length === 0) return
    const list = failing.map((check) => `- ${check.name}${check.url ? ` (${check.url})` : ""}`).join("\n")
    void sendFix(currentPr, `${prHeader(currentPr)}\n\nFailing CI checks:\n${list}`, "pr.fixCiPrompt", "edit", {
      count: failing.length,
    })
  }

  const fixConflicts = (currentPr: Details) => {
    void sendFix(currentPr, `${prHeader(currentPr)}\n\nMergeable state: CONFLICTING`, "pr.updateBasePrompt", "edit", {
      base: currentPr.base,
    })
  }

  const mergeBase = (currentPr: Details) => {
    void sendFix(
      currentPr,
      `${prHeader(currentPr)}\n\nMerge state: ${currentPr.mergeState || "UNKNOWN"}${currentPr.behindBy ? `, ${currentPr.behindBy} commits behind ${currentPr.base}` : ""}`,
      "pr.updateBasePrompt",
      "edit",
      { base: currentPr.base },
    )
  }

  const copyBranch = async (branchName: string) => {
    try {
      await ctx.system.copy(branchName)
      setCopiedBranch(true)
      setTimeout(() => setCopiedBranch(false), 1500)
    } catch {
      // The clipboard refused; the button just doesn't confirm the copy.
    }
  }

  const copyPathValue = async (key: string, value: string) => {
    try {
      await ctx.system.copy(value)
      setCopiedPath(key)
      setTimeout(() => {
        if (copiedPath() === key) setCopiedPath(undefined)
      }, 1500)
    } catch {
      // The clipboard refused; the button just doesn't confirm the copy.
    }
  }
  return {
    ask,
    askConversation,
    attachConversation,
    attachThread,
    canAsk,
    canAttach,
    copyBranch,
    copyPathValue,
    firstLine,
    fixCi,
    fixConflicts,
    mergeBase,
  }
}
