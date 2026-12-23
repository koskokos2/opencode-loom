import type { Context } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { onCleanup } from "solid-js"
import type { DiffLine } from "../../diff/parse"
import type { LineSelection } from "../line-selection"
import type { createCommentKeeper } from "./comment-keeper"
import { createCodeSelection } from "./code-selection"
import type { createFileList } from "./files"

export type CopyAndKeysDeps = {
  closeMenu: (event: PointerEvent) => void
  comment: Pick<ReturnType<typeof createCommentKeeper>, "asking" | "writing">
  commentOpen: Accessor<boolean>
  ctx: Context
  explainMenu: Accessor<string | undefined>
  fileAsk: Accessor<string | undefined>
  lineRangeOf: (sel: LineSelection) => { from: number; to: number; picked: DiffLine[]; label: string }
  lineSelection: Accessor<LineSelection | undefined>
  listedPaths: ReturnType<typeof createFileList>["listedPaths"]
  setCommentOpen: Setter<boolean>
  setExplainMenu: Setter<string | undefined>
  setFileAsk: Setter<string | undefined>
  setFilesOpen: Setter<boolean>
  setFilterOpen: ReturnType<typeof createFileList>["setFilterOpen"]
  setLineSelection: Setter<LineSelection | undefined>
  setMenuOpen: Setter<boolean>
  setMoreOpen: Setter<boolean>
  visible: () => boolean
}

export function createCopyAndKeys(deps: CopyAndKeysDeps) {
  const {
    closeMenu,
    comment,
    commentOpen,
    ctx,
    explainMenu,
    fileAsk,
    lineRangeOf,
    lineSelection,
    listedPaths,
    setCommentOpen,
    setExplainMenu,
    setFileAsk,
    setFilesOpen,
    setFilterOpen,
    setLineSelection,
    setMenuOpen,
    setMoreOpen,
    visible,
  } = deps
  const selectedCode = createCodeSelection(listedPaths)
  let lastCopyAt = 0
  const copySelectedLines = (clipboard?: DataTransfer | null, force = false) => {
    if (!visible()) return false
    const sel = lineSelection()
    if (!sel) return false
    if (!force) {
      const active = document.activeElement
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      ) {
        return false
      }
      if (window.getSelection()?.toString()) return false
    }
    const now = Date.now()
    if (now - lastCopyAt < 150) return true
    lastCopyAt = now
    const { picked, label } = lineRangeOf(sel)
    // Clicking a blended single-line edit selects [del, add]; copy only the updated line instead of duplicating both.
    const copyLines = picked.length === 2 && picked[0].kind === "del" && picked[1].kind === "add" ? [picked[1]] : picked
    const text = copyLines.map((line) => line.text).join("\n")
    clipboard?.setData("text/plain", text)
    void ctx.system
      .copy(text)
      .then(() => ctx.toast.show({ title: ctx.t("changes.copiedRange", { range: label }) }))
      .catch(() => {})
    return true
  }
  const onKeyDown = (event: KeyboardEvent) => {
    // An input method uses these keys for its own list of candidates.
    if (event.isComposing) return
    if (event.key === "Escape") {
      const target = event.target instanceof Element ? event.target : undefined
      if (target?.closest("[data-owns-escape]")) return
      setMenuOpen(false)
      setFilterOpen(false)
      setMoreOpen(false)
      setFilesOpen(false)
      if (explainMenu()) {
        setExplainMenu(undefined)
        return
      }
      // From anywhere but its own box, Escape leaves what's written alone.
      const box = target?.closest(".wcp-inline-comment")
      const question = !!box?.closest(".wcp-file-ask")
      if (fileAsk() && (question || !(box || comment.asking()))) {
        setFileAsk(undefined)
        return
      }
      if (commentOpen() && ((box && !question) || !comment.writing())) {
        setCommentOpen(false)
        return
      }
      if (!commentOpen()) setLineSelection(undefined)
      return
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "c") return
    if (!copySelectedLines()) return
    event.preventDefault()
    event.stopPropagation()
  }
  const onCopy = (event: ClipboardEvent) => {
    if (copySelectedLines(event.clipboardData)) return event.preventDefault()
    const active = document.activeElement
    if (!visible() || !event.clipboardData || active?.matches("input, textarea, [contenteditable]")) return
    const text = selectedCode()
    if (text === undefined) return
    event.clipboardData.setData("text/plain", text)
    event.preventDefault()
  }
  document.addEventListener("pointerdown", closeMenu, true)
  document.addEventListener("keydown", onKeyDown, true)
  document.addEventListener("copy", onCopy, true)
  onCleanup(() => {
    document.removeEventListener("pointerdown", closeMenu, true)
    document.removeEventListener("keydown", onKeyDown, true)
    document.removeEventListener("copy", onCopy, true)
  })
  return copySelectedLines
}
