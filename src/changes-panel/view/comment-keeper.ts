import type { Context } from "@opencode/plugin/gui"
import type { Accessor } from "solid-js"
import { batch, createEffect, createSignal, on, onCleanup, untrack } from "solid-js"
import type { DiffLine } from "../../diff/parse"
import type { BranchCommits } from "../../rpc/git-types"
import type { ChangesPanelDeps, KeptComment } from "../deps"
import { spotKey, spotOf } from "../comment-spot"
import { basename } from "../file-tree"
import { findKept, keepLines } from "../kept-lines"
import type { LineSelection } from "../line-selection"
import type { GapState } from "../rows"
import { createFieldFocus } from "./field-focus"

export type CommentKeeperDeps = {
  comments: ChangesPanelDeps["comments"]
  late: ChangesPanelDeps["late"]
  /** The view the lines belong to; the same file has other lines in another view. */
  view: () => KeptComment["view"]
  /** The session and the folder or PR the panel shows. */
  place: () => string
  commentOpen: Accessor<boolean>
  commits: Accessor<BranchCommits | undefined>
  ctx: Context
  draft: { text: string; to: "agent" | "pr" }
  fileAsk: Accessor<string | undefined>
  fileAskText: Accessor<string>
  gapStates: Map<string, GapState>
  lineSelection: Accessor<LineSelection | undefined>
  listedPaths: Accessor<readonly string[]>
  setCommentOpen: (open: boolean) => void
  setDraft: (draft: { text: string; to: "agent" | "pr" }) => void
  setFileAsk: (path: string | undefined) => void
  setFileAskText: (text: string) => void
  setLineSelection: (selection: LineSelection | undefined) => void
}

type Sent = { path: string; to: string; text: string; spot?: string }
const MAX_GAP_PATCH = 256 * 1024
const MAX_KEPT = 20

/** The folder or PR of a place, without its session: sessions in one folder show the same lines. */
const sourceOf = (place: string) => place.slice(place.indexOf("\n") + 1)

/** What decides the lines on screen: the working copy's mode doesn't while a commit or the agent's turn is shown. */
const viewKey = ({ mode, commit, turn }: KeptComment["view"]) =>
  turn ? "turn" : commit ? `commit ${commit}` : `working ${mode}`
const sameView = (a: KeptComment["view"], b: KeptComment["view"]) => viewKey(a) === viewKey(b)

/**
 * Holds what was written about lines or files and not sent: one line comment and one file question are open at a time,
 * and the others wait here until their lines are on screen and nothing else is selected. A host that unmounts the panel
 * for another tab or session gets them back through `comments`.
 */
export function createCommentKeeper(input: CommentKeeperDeps) {
  const { comments, late, view, place, commentOpen, commits, ctx, draft, fileAsk, fileAskText } = input
  const { gapStates, lineSelection, listedPaths } = input
  const { setCommentOpen, setDraft, setFileAsk, setFileAskText, setLineSelection } = input
  /** The last one written comes first. */
  const [kept, setKept] = createSignal<readonly KeptComment[]>(comments?.get() ?? [])
  /** Comments on their way to GitHub or the message box, which must not be offered as unsent meanwhile. */
  const [sending, setSending] = createSignal<readonly Sent[]>([])
  /** The lines of the diffs on screen, and the folder or PR and the view they're from. */
  const shownLines = new Map<string, { source: string; view: string; lines: readonly DiffLine[] }>()
  /** Comments the person knows are waiting. */
  const told = new WeakSet<KeptComment>()
  // Where what's open was written. The panel's own view can already be the next one when it's put away.
  let at = untrack(() => ({ place: place(), view: view() }))

  /** The comment whose box was opened again. Its lines may have moved since it was sent. */
  let reopened: KeptComment | undefined
  const isSame = (a: Sent, b: Sent) =>
    a.path === b.path && a.to === b.to && a.text.trim() === b.text.trim() && a.spot === b.spot
  const isSending = (entry: Sent) => sending().some((item) => isSame(item, entry))
  const spotIn = (selection: LineSelection, to: "agent" | "pr") => {
    const spot = spotOf(selection, to)
    return spot && spotKey(spot)
  }
  const written = () => (commentOpen() && draft.text.trim() ? lineSelection() : undefined)
  const openComment = () => {
    const selection = written()
    if (!selection) return
    const comment = { path: selection.path, text: draft.text, to: draft.to }
    const before = reopened && isSame({ ...reopened, spot: undefined }, comment) ? reopened : undefined
    return { ...comment, spot: before ? before.spot : spotIn(selection, draft.to) }
  }
  const lineComment = (): KeptComment | undefined => {
    const selection = written()
    const comment = openComment()
    if (!selection || !comment) return
    const gaps = gapStates.get(selection.path)
    return {
      ...at,
      ...comment,
      lines: keepLines(selection),
      ...(gaps && gaps.patch.length <= MAX_GAP_PATCH ? { gaps } : {}),
    }
  }
  const question = (): KeptComment | undefined => {
    const path = fileAsk()
    return path && fileAskText().trim() ? { ...at, path, text: fileAskText(), to: "agent" } : undefined
  }
  const keep = (entries: (KeptComment | undefined)[]) =>
    setKept((list) => [...entries.filter((entry) => !!entry), ...list].slice(0, MAX_KEPT))
  const drop = (entry: KeptComment) => setKept((list) => list.filter((item) => item !== entry))
  /** Puts something written away, and says so, as it leaves the screen. */
  const putAway = (entry: KeptComment | undefined) => {
    if (!entry) return
    keep([entry])
    if (isSending(entry)) return
    told.add(entry)
    ctx.toast.show({ title: ctx.t("changes.commentKept"), description: ctx.t("changes.commentKeptDetail") })
  }
  const ask = (path: string | undefined, text: string) =>
    batch(() => {
      setFileAsk(path)
      setFileAskText(text)
    })

  // A commit that was amended or rebased away has no view of its own any more.
  const gone = (commit: string | undefined) => {
    const list = commits()?.commits
    return !!commit && !!list && (commit === "all" ? !list.length : !list.some((entry) => entry.sha === commit))
  }
  const belongs = (entry: KeptComment) =>
    entry.place === at.place &&
    (!entry.lines ||
      sameView(entry.view, at.view) ||
      (gone(entry.view.commit) && (at.view.commit === "all" || !at.view.commit)))
  /** Opens again whatever was put away and has its lines on screen, the last one first. */
  const reopen = () => {
    // Until the effect below has put away what the last view had open.
    if (place() !== at.place || !sameView(view(), at.view)) return
    for (const entry of kept()) {
      if (!belongs(entry) || isSending(entry)) continue
      if (!entry.lines) {
        // A question needs no lines, which a collapsed, binary or summarized file never shows.
        if (fileAsk() || !listedPaths().includes(entry.path)) continue
        drop(entry)
        ask(entry.path, entry.text)
        continue
      }
      const shown = shownLines.get(entry.path)
      if (shown?.view !== viewKey(at.view) || shown.source !== sourceOf(at.place) || lineSelection()) continue
      const { lines } = shown
      const from = findKept(entry.lines, lines)
      if (from === undefined) {
        // Without knowing its lines the comment can't be sent as written, so its text goes to the file's question box.
        // One that an edit just took off the screen goes before a question nobody has started to write.
        if (fileAsk() && (question() || told.has(entry))) {
          if (!told.has(entry))
            ctx.toast.show({ title: ctx.t("changes.commentKept"), description: ctx.t("changes.commentWaits") })
          told.add(entry)
          continue
        }
        drop(entry)
        ask(entry.path, entry.text)
        ctx.toast.show({
          title: ctx.t("changes.commentMoved"),
          description: ctx.t("changes.commentMovedDetail", { file: basename(entry.path) }),
        })
        continue
      }
      const end = from + entry.lines.count - 1
      const [anchor, focus] = entry.lines.backwards ? [end, from] : [from, end]
      batch(() => {
        drop(entry)
        reopened = entry
        setLineSelection({ path: entry.path, anchor, focus, lines })
        setCommentOpen(true)
        setDraft({ text: entry.text, to: entry.to })
      })
    }
  }

  // Runs after the diffs' own cleanup, which records their expanded gaps.
  onCleanup(() => comments?.set([lineComment(), question(), ...kept()].filter((entry) => !!entry).slice(0, MAX_KEPT)))
  createEffect(
    on([place, () => view().mode, () => view().commit, () => view().turn], () => {
      const next = { place: place(), view: view() }
      putAway(lineComment())
      if (next.place !== at.place) {
        putAway(question())
        ask(undefined, "")
      }
      at = next
      batch(() => {
        setLineSelection(undefined)
        setCommentOpen(false)
      })
      reopen()
    }),
  )
  createEffect(() => {
    if (!kept().length) return
    void sending()
    void lineSelection()
    void fileAsk()
    void commits()
    void listedPaths()
    untrack(reopen)
  })
  // A file that leaves the list, as when all of it is staged, takes the box with it.
  createEffect(() => {
    const paths = listedPaths()
    const [line, file] = [lineSelection()?.path, fileAsk()]
    if (!paths.length || (!line && !file)) return
    untrack(() => {
      const comment = line && !paths.includes(line) && lineComment()
      if (comment) {
        putAway(comment)
        batch(() => {
          setLineSelection(undefined)
          setCommentOpen(false)
        })
      }
      const asked = file && !paths.includes(file) && question()
      if (asked) {
        putAway(asked)
        ask(undefined, "")
      }
    })
  })
  createEffect(() => {
    const result = late?.()
    if (result?.kind !== "lateComment") return
    const { path, text, to = "pr", line, side = "RIGHT" } = result
    const spot = line === undefined ? undefined : spotKey({ ...result, line, side })
    const posted = { path, text, to, spot }
    untrack(() => {
      const sent = kept().find((entry) => isSame(entry, posted))
      if (sent) return drop(sent)
      const open = openComment()
      if (open && isSame(open, posted)) {
        setLineSelection(undefined)
        setCommentOpen(false)
      } else if (fileAsk() === path && fileAskText().trim() === text.trim()) ask(undefined, "")
    })
  })

  return {
    /** Where the cursor was in the two boxes, which are drawn again whenever their diff is. */
    lineFocus: createFieldFocus(),
    questionFocus: createFieldFocus(),
    gaps: (path: string) => kept().find((entry) => entry.path === path)?.gaps,
    /** Whether the open line comment has text, in `path` if given. */
    writing: (path?: string) => {
      const selection = written()
      return !!selection && (path === undefined || selection.path === path)
    },
    asking: () => !!question(),
    /** Call before selecting other lines. */
    leave() {
      putAway(lineComment())
      reopened = undefined
    },
    /** Call before a file's changed diff clears its selection. A cached diff is often replaced right after it's shown. */
    hold(path: string) {
      shownLines.delete(path)
      const entry = lineComment()
      if (entry?.path === path) keep([entry])
    },
    /** Hears a file's lines when they're shown or change, and nothing once they're gone. */
    lines(path: string, lines: readonly DiffLine[] | undefined) {
      if (!lines) return void shownLines.delete(path)
      // Only a host that keeps comments shows an empty diff first and its lines later.
      if (lines.length === 0 && comments) return
      shownLines.set(path, { source: sourceOf(untrack(place)), view: viewKey(untrack(view)), lines })
      untrack(reopen)
    },
    /** Opens the question box of a file. */
    askAbout(path: string) {
      if (fileAsk() === path) return
      putAway(question())
      const before = kept().find((entry) => !entry.lines && entry.path === path && belongs(entry))
      if (before) drop(before)
      this.questionFocus.want()
      ask(path, before?.text ?? "")
    },
    /** Whether the open comment is on its way to GitHub. Another one can be written in the file meanwhile. */
    posting(path: string) {
      const open = sending().length && draft.to === "pr" ? openComment() : undefined
      return open?.path === path && isSending(open)
    },
    /** Whether the open comment is the one sent from `selection`, also if its lines moved since. */
    isOpen(path: string, to: "agent" | "pr", text: string, selection: LineSelection) {
      const open = openComment()
      return !!open && isSame(open, { path, to, text, spot: spotIn(selection, to) })
    },
    /**
     * Call when sending starts, with the lines it's about, and the result once it's known whether it arrived. One about
     * a whole file has no lines.
     */
    send(path: string, to: "agent" | "pr", text: string, selection?: LineSelection) {
      // Now it's sent from where it is.
      if (selection) reopened = undefined
      const item = { path, to, text, spot: selection && spotIn(selection, to) }
      setSending((list) => [...list, item])
      return (arrived: boolean) =>
        batch(() => {
          const sent = arrived ? kept().find((entry) => isSame(entry, item)) : undefined
          if (sent) drop(sent)
          setSending((list) => list.filter((entry) => entry !== item))
        })
    },
  }
}
