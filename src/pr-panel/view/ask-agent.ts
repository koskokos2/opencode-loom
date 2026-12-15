import type { Context, IconName } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import type { PromptKey, PromptVars } from "../../prompts"
import type { PrCheck, PrConversationComment, ReviewThread } from "../../rpc/github-types"
import type { PrPanelDeps } from "../deps"
import { handles, threadText } from "../thread-text"
import type { Details, PrTarget } from "../types"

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
  // A one-line preview for collapsed comments and threads: the first line with text, without Markdown markers.
  const firstLine = (body: string) =>
    (
      body
        .replace(/<!--[\s\S]*?-->/g, "")
        .split("\n")
        .map((line) =>
          line
            .replace(/<[^>]*>/g, "")
            .replace(/^\s*(?:>+|#+|[-*+]|\d+\.)\s*/, "")
            .replace(/[*_`~]/g, "")
            .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
            .trim(),
        )
        .find((line) => line.length > 0 && !/^\[!\w+\]$/.test(line)) ?? ""
    ).slice(0, 200)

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
    const tracking = deps.gitStateOf(props.directory)?.tracking
    if (!tracking || current !== branch) return text
    const split = tracking.indexOf(":")
    const head = tracking.slice(split + 1)
    if (head === branch) return text
    return `${text}\n\n${ctx.t("pr.forkPushNote", { branch, head, repo: tracking.slice(0, split) })}`
  }

  const ask = (currentPr: Details, threads: readonly ReviewThread[], mode: "assess" | "fix" = "assess") => {
    if (threads.length === 0) return
    markThreadsSeen(threads)
    sendQuote(
      currentPr,
      [
        `${currentPr.repo}#${currentPr.number}: ${currentPr.title} (${currentPr.branch} → ${currentPr.base}, ${currentPr.url})`,
        ...threads.map((thread) =>
          mode === "fix" ? `${threadText(thread)}\n\n${handles(currentPr, thread)}` : threadText(thread),
        ),
      ].join("\n\n---\n\n"),
      mode === "fix" ? pushPrompt(currentPr, "pr.fixPrompt") : deps.prompt("pr.askPrompt"),
    )
  }

  const askConversation = (currentPr: Details, comment: PrConversationComment, mode: "assess" | "fix") => {
    const header = `${currentPr.repo}#${currentPr.number}: ${currentPr.title} (${currentPr.branch} → ${currentPr.base}, ${currentPr.url})`
    const label = comment.role ? ` (${comment.role})` : ""
    sendQuote(
      currentPr,
      `${header}\n\n@${comment.author}${label} (${comment.url}):\n${comment.body.trim()}`,
      mode === "fix" ? pushPrompt(currentPr, "pr.fixPrompt") : deps.prompt("pr.askPrompt"),
      mode === "fix" ? "edit" : "comment",
    )
  }

  const fixCi = (currentPr: Details, failing: readonly PrCheck[]) => {
    if (failing.length === 0) return
    const list = failing.map((check) => `- ${check.name}${check.url ? ` (${check.url})` : ""}`).join("\n")
    sendQuote(
      currentPr,
      `${currentPr.repo}#${currentPr.number}: ${currentPr.title} (${currentPr.branch} → ${currentPr.base}, ${currentPr.url})\n\nFailing CI checks:\n${list}`,
      pushPrompt(currentPr, "pr.fixCiPrompt", { count: failing.length }),
      "edit",
    )
  }

  const fixConflicts = (currentPr: Details) => {
    sendQuote(
      currentPr,
      `${currentPr.repo}#${currentPr.number}: ${currentPr.title} (${currentPr.branch} → ${currentPr.base}, ${currentPr.url})\n\nMergeable state: CONFLICTING`,
      pushPrompt(currentPr, "pr.updateBasePrompt", { base: currentPr.base }),
      "edit",
    )
  }

  const mergeBase = (currentPr: Details) => {
    sendQuote(
      currentPr,
      `${currentPr.repo}#${currentPr.number}: ${currentPr.title} (${currentPr.branch} → ${currentPr.base}, ${currentPr.url})\n\nMerge state: ${currentPr.mergeState || "UNKNOWN"}${currentPr.behindBy ? `, ${currentPr.behindBy} commits behind ${currentPr.base}` : ""}`,
      pushPrompt(currentPr, "pr.updateBasePrompt", { base: currentPr.base }),
      "edit",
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
