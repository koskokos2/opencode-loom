import type { ChangedFile } from "../../rpc/git-types"
import { spotOf } from "../comment-spot"
import { basename } from "../file-tree"
import type { LineSelection } from "../line-selection"
import type { ExplainAndPatchDeps } from "./explain"

/** Sends lines or a whole file to the session's message box, with a question or a request to explain them. */
export function createQuotes(input: ExplainAndPatchDeps) {
  const {
    clearLineSelection,
    commentKeeper,
    commentOpen,
    ctx,
    deps,
    fileAsk,
    fileAskText,
    lineRangeOf,
    preview,
    props,
    range,
    remote,
    selectionFor,
    setFileAsk,
    turnView,
    viewedCommit,
    workMode,
  } = input

  const composer = () => ctx.screen.current()?.composer
  const canExplain = () => !!composer()?.delivery() && !!composer()?.quotable()
  const explainScope = (file: ChangedFile) => {
    if (turnView()) return `Last agent turn's changes · ${file.path}`
    const pr = preview()
    if (remote() && pr) return `Pull request ${pr.repo}#${pr.number}, as GitHub's diff shows it · ${file.path}`
    const currentRange = range()
    if (currentRange) {
      const commit = viewedCommit()
      const label = commit
        ? `Commit ${commit.sha.slice(0, 8)} (${commit.subject})`
        : pr
          ? `Pull request ${pr.repo}#${pr.number} as on GitHub, in ${props.directory}`
          : "Branch commits"
      return `${label} · ${file.path} (git diff ${currentRange.from}..${currentRange.to} -- ${file.path})`
    }
    const currentMode = workMode()
    if (currentMode === "staged") return `Staged changes · ${file.path} (git diff --cached -- ${file.path})`
    if (currentMode === "all") return `Uncommitted changes · ${file.path} (git diff HEAD -- ${file.path})`
    return file.unstaged === "?"
      ? `New untracked file · ${file.path}`
      : `Unstaged changes · ${file.path} (git diff -- ${file.path})`
  }
  const quoteSelection = (file: ChangedFile, sel: LineSelection) => {
    const { picked, label } = lineRangeOf(sel)
    const snippet = picked
      .map((line) => {
        const num = line.kind === "del" ? line.old : line.new
        const mark = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "
        return `${num ?? ""} ${mark}${line.text}`
      })
      .join("\n")
    return {
      label,
      text: `${explainScope(file)} (${label})\n\n\`\`\`diff\n${snippet}\n\`\`\``,
      source: {
        label: `${basename(file.path)}:${label}`,
        icon: "file-document" as const,
        subject: `${file.path}:${label}`,
      },
    }
  }
  // Another comment can be started while one is on its way. A reloaded diff replaces the selection, so an open comment
  // is told apart by its text and the lines it was sent from.
  const clearSent = (path: string, sel: LineSelection | undefined, to: "agent" | "pr", text: string) => {
    const current = selectionFor(path)
    if (!current) return
    const same = commentOpen() ? !!sel && commentKeeper.isOpen(path, to, text, sel) : current === sel
    if (same) clearLineSelection(path)
  }
  let quoting = false
  /** Whether the message box took it. A host that can refuse says so, and until then nothing written is cleared. */
  const sendSelection = async (file: ChangedFile, comment: string, send: boolean, wholeFile = false) => {
    const target = composer()
    if (!target || quoting) return false
    const sel = wholeFile ? undefined : selectionFor(file.path)
    const quoted = sel
      ? quoteSelection(file, sel)
      : {
          text: explainScope(file),
          source: { label: basename(file.path), icon: "file-document" as const, subject: file.path },
        }
    if (deps.quote) {
      quoting = true
      const sent = commentKeeper.send(file.path, "agent", comment, sel)
      let taken = false
      try {
        taken = await deps.quote({ text: quoted.text, comment, path: file.path, ...(sel && spotOf(sel, "agent")) })
        if (taken && sel) clearSent(file.path, sel, "agent", comment)
      } finally {
        quoting = false
        sent(taken)
      }
      if (!taken) return false
      if (!send) ctx.toast.show({ title: ctx.t("changes.attached", { target: quoted.source.label }) })
      return true
    }
    deps.exitFullWidth?.(props.sessionID)
    const commentID = `${ctx.id}:comment-${Date.now()}`
    target.attach({ type: "quote", commentID, text: quoted.text, comment, source: quoted.source })
    if (sel) clearLineSelection()
    if (send) target.send(commentID)
    else {
      target.focus()
      ctx.toast.show({ title: ctx.t("changes.attached", { target: quoted.source.label }) })
    }
    return true
  }
  const explain = (file: ChangedFile) => sendSelection(file, deps.prompt("changes.explainPrompt"), true)
  const explainFile = (file: ChangedFile) => sendSelection(file, deps.prompt("changes.explainPrompt"), true, true)
  const askAboutFile = async (file: ChangedFile) => {
    const question = fileAskText().trim()
    if (!question || !(await sendSelection(file, question, true, true))) return
    if (fileAsk() === file.path && fileAskText().trim() === question) setFileAsk(undefined)
  }
  return { askAboutFile, canExplain, clearSent, explain, explainFile, sendSelection }
}
