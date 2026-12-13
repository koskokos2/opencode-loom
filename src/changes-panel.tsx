import type { Context, IconName } from "@opencode/plugin/gui"
import { createDiffBody } from "./changes-panel/diff-body"
import { createImageCompare } from "./changes-panel/image-compare"
import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack, type JSX } from "solid-js"
import { createStore, reconcile, unwrap } from "solid-js/store"
import {
  CHANGES_CACHE_SHOWN_MS,
  changesCache,
  collapsedMemory,
  commitDrafts,
  commitReads,
  commitsCache,
  DIR_CACHE_MAX,
  dropDiffCache,
  getLru,
  putLru,
  rangeFilesCache,
  REMOTE_CACHE_MAX,
  remoteCache,
  storeCopy,
  viewedMemory,
  type ViewedRead,
  viewedReads,
  viewedSeeded,
  viewedWrites,
} from "./changes-panel/caches"
import { Checkbox } from "./changes-panel/checkbox"
import { type ChangesPanelDeps, fileList } from "./changes-panel/deps"
import { caretAt, prefersReducedMotion } from "./changes-panel/dom"
import { badgeOf, isGeneratedPath, isTestPath } from "./changes-panel/file-badges"
import { countsIn, inMode, isLargeDiff, minimizedOf, stageStateOf, statusOf } from "./changes-panel/file-state"
import { basename, buildTree, dirOf, filesUnder, lowerPath, samePaths, type TreeNode } from "./changes-panel/file-tree"
import {
  escapeRegExp,
  IDENT_CHAR,
  IDENT_HIGHLIGHT,
  IDENT_STOPWORDS,
  MAX_IDENT_RANGES,
} from "./changes-panel/identifiers"
import {
  BODY_PADDING,
  BRANCH_ELLIPSIS_WIDTH,
  BRANCH_MIN_WIDTH,
  BRANCH_TAIL,
  CHUNK_MEMORY_MAX,
  CONTEXT_STEPS,
  EMPTY_BODY_HEIGHT,
  FILE_HEAD_HEIGHT,
  GAP_HEIGHT,
  GATE_HEIGHT,
  GLIDE_MAX_MS,
  IMAGE_BODY_HEIGHT,
  LINE_HEIGHT,
  MAX_WRITES_PER_FRAME,
  MENU_GROUP_HEIGHT,
  MIN_DIFF_WIDTH,
  MIN_TREE_WIDTH,
  MIN_VIEWPORT_PX,
  MINIMAP_REDRAW_MS,
  NARROW_WIDTH,
  POLL_BACKOFF,
  POLL_MS,
  SCROLL_INPUT_EVENTS,
  SECTION_OVERSCAN_PX,
  SPLIT_MIN_WIDTH,
  TREE_OVERSCAN_PX,
  TREE_ROW_HEIGHT,
  VIEWED_STALE_MS,
} from "./changes-panel/layout"
import {
  type CommitPlace,
  type CommitView,
  type DiffMode,
  MODE_ICONS,
  MODES,
  type ViewedState,
  workingMode,
  type WorkMode,
} from "./changes-panel/modes"
import { prChangesTabId, type PrRef, prRefKey } from "./changes-panel/pr-ref"
import {
  createScrollViewport,
  type GapState,
  listWindow,
  MINIMAP_CODES,
  MINIMAP_COLORS,
  type MinimapMark,
  sameWindow,
  sectionAt,
} from "./changes-panel/rows"
import { type LineAnchor, type ScrollSpot } from "./changes-panel/scroll-spot"
import { type DiffLine } from "./diff/parse"
import { type PrCommentPosition } from "./diff/pr-comment-position"
import { commitHookFailed, plainGitOutput, PUSH_COMMAND, type FailureReport } from "./git-recovery"
import { isRasterImagePath, isSvgPath } from "./image-types"
import { isMacPlatform, KeyHint, keysLabel, submitKeys } from "./key-hint"
import type { PolishField } from "./polish"
import { type Lane } from "./requests"
import type {
  BranchCommits,
  ChangedFile,
  Changes,
  CommitResult,
  DraftCommitResult,
  GitResult,
  PrFetch,
} from "./rpc/git-types"
import type { PrFilePatches } from "./rpc/github-types"

// Part of the panel's public interface, alongside createChangesPanel.
export { prChangesTabId, prRefKey, type PrRef } from "./changes-panel/pr-ref"
export type { ScrollSpot } from "./changes-panel/scroll-spot"

// Marks GitHub accepted from this window, by `repo#number@head` and path, numbered in the order they landed. A read
// that started before a mark landed can't have seen it, so the mark wins over what that read says.
let viewedWriteCount = 0

const PANEL_SOURCE = "Loom's Git changes panel"

export function createChangesPanel(ctx: Context, deps: ChangesPanelDeps) {
  const ui = ctx.ui
  const read = <T,>(lane: Lane, label: string, task: () => Promise<T>, signal?: AbortSignal) =>
    deps.scheduler ? deps.scheduler.schedule(lane, task, { label, signal }) : task()
  const panelKey = `${ctx.id}:changes`
  // Reveal and working requests stay set after they're handled, and the panel remounts when it's shown again for a
  // session, so what was handled is tracked here rather than per mount; otherwise a remount would replay the last one.
  let lastRevealSeq = 0
  let lastWorkingSeq = 0

  /**
   * Without `pr`, the session folder's own changes. With it, that PR's commits as on GitHub, read from `directory`
   * (a folder whose origin is the PR's repo), or with `remote`, GitHub's patches without any local folder.
   */
  function View(props: {
    sessionID: string
    directory: string
    pr?: PrRef
    remote?: boolean
    /** A local clone this PR tab could read from instead of GitHub's diff. */
    offer?: { folder: string; use: () => void }
  }): JSX.Element {
    // In lower case, as GitHub ignores case in repo names, so the PR's saved view and place don't split by casing.
    const prKey = untrack(() => (props.pr ? prRefKey(props.pr).toLowerCase() : undefined))
    const tabKey = untrack(() => (props.pr ? `${ctx.id}:${prChangesTabId(props.pr)}` : panelKey))
    const remote = () => !!props.pr && !!props.remote
    const visible = () => {
      const current = ctx.sessions.current()
      return !!current && current.id === props.sessionID && ctx.layout.state(tabKey, current) === "visible"
    }
    // A PR tab keeps its own view beside the session's, and only ever shows the PR's commits.
    const viewKey = (sessionID: string) => (prKey ? `${sessionID}\n${prKey}` : sessionID)
    const savedTurn = (saved: { commit?: CommitView; turn?: boolean } | undefined) =>
      !prKey && !!deps.lastTurn && !saved?.commit && !!saved?.turn
    const savedView = untrack(() => deps.view?.get(viewKey(props.sessionID)))
    const [workMode, setWorkMode] = createSignal<WorkMode>(savedView?.mode ?? "unstaged")
    // A saved commit view is checked against the branch's commits once they load (see loadCommits).
    const [commitView, setCommitView] = createSignal<CommitView | undefined>(
      savedView?.commit ?? (prKey ? "all" : undefined),
    )
    const [turnView, setTurnView] = createSignal(savedTurn(savedView))
    createEffect(
      on(
        [workMode, commitView, turnView],
        ([mode, commit, turn]) => deps.view?.set(viewKey(props.sessionID), { mode, commit, turn }),
        { defer: true },
      ),
    )
    createEffect(on(commitView, (view) => view && setTurnView(false), { defer: true }))
    // The render stays mounted across session switches, so each session's own view is loaded when it's shown.
    createEffect(
      on(
        () => props.sessionID,
        (sessionID) => {
          const saved = deps.view?.get(viewKey(sessionID))
          batch(() => {
            setWorkMode(saved?.mode ?? "unstaged")
            setCommitView(saved?.commit ?? (prKey ? "all" : undefined))
            setTurnView(savedTurn(saved))
          })
        },
        { defer: true },
      ),
    )
    const preview = createMemo(() => (props.pr ? deps.prDetails?.get(props.pr) : undefined), undefined, {
      equals: (a, b) =>
        a?.repo === b?.repo &&
        a?.number === b?.number &&
        a?.branch === b?.branch &&
        a?.base === b?.base &&
        a?.headSha === b?.headSha &&
        a?.baseSha === b?.baseSha &&
        a?.id === b?.id,
    })
    const previewKey = () => prKey
    // A PR has only commits to show.
    createEffect(() => {
      if (prKey && !commitView()) setCommitView("all")
    })
    const [previewStatus, setPreviewStatus] = createSignal<{ fetching: true } | { error: string }>()
    const previewFetching = () => {
      const status = previewStatus()
      return !!preview() && !!status && "fetching" in status
    }
    const previewError = () => {
      const status = previewStatus()
      return preview() && status && "error" in status ? status.error : undefined
    }
    const mode = (): DiffMode => (turnView() ? "turn" : commitView() ? "range" : workMode())
    // Commit views and the agent turn show changes that can't be staged, discarded or committed from here.
    const readOnly = () => turnView() || !!commitView()
    const [commits, setCommits] = createSignal<BranchCommits>()
    const rangeView = () => `${props.directory}\n${commitView()}`
    const [rangeFiles, setRangeFiles] = createStore<{
      key?: string
      view?: string
      files: ChangedFile[]
      total: number
    }>({
      files: [],
      total: 0,
    })
    // The commits a commit view compares; undefined until the commit list has loaded.
    const range = createMemo(
      () => {
        const view = commitView()
        const list = commits()
        if (!view || !list?.from || !list.head) return undefined
        return view === "all" ? { from: list.from, to: list.head } : { from: `${view}^`, to: view }
      },
      undefined,
      { equals: (a, b) => a?.from === b?.from && a?.to === b?.to },
    )
    // Refreshes are reconciled by path, so unchanged files keep their rows and loaded diffs instead of re-rendering.
    const [changes, setChanges] = createStore<{
      loaded: boolean
      branch?: string
      files: ChangedFile[]
      total: number
    }>({
      loaded: false,
      files: [],
      total: 0,
    })
    // Bumped whenever the listed files are replaced or updated. Computations over the whole list depend on it and read
    // the files untracked, rather than subscribing to every field of tens of thousands of files; rows on screen still
    // track their own file.
    const [filesVersion, setFilesVersion] = createSignal(0)
    const bumpFiles = () => setFilesVersion((v) => v + 1)
    const [error, setError] = createSignal<string>()
    const [selected, setSelected] = createSignal<string>()
    type LineSelection = { path: string; anchor: number; focus: number; lines: readonly DiffLine[] }
    const [lineSelection, setLineSelection] = createSignal<LineSelection>()
    const [draggingPath, setDraggingPath] = createSignal<string>()
    const [commentOpen, setCommentOpen] = createSignal(false)
    const [draft, setDraft] = createStore<{ text: string; to: "agent" | "pr" }>({ text: "", to: "agent" })
    createEffect(() => {
      if (!commentOpen()) setDraft("text", "")
    })
    const gapStates = new Map<string, GapState>()
    const chunkMemory = new Map<string, Map<number, number>>()
    let pendingClear: { anchor: number; index: number } | undefined
    const stopDrag = (event: PointerEvent) => {
      setDraggingPath(undefined)
      if (!pendingClear) return
      pendingClear = undefined
      if (event.type === "pointerup") setLineSelection(undefined)
    }
    window.addEventListener("pointerup", stopDrag)
    window.addEventListener("pointercancel", stopDrag)
    onCleanup(() => {
      window.removeEventListener("pointerup", stopDrag)
      window.removeEventListener("pointercancel", stopDrag)
    })
    const lineRangeOf = (sel: LineSelection) => {
      const from = Math.min(sel.anchor, sel.focus)
      const to = Math.max(sel.anchor, sel.focus)
      const picked = sel.lines.slice(from, to + 1)
      const numOf = (line: DiffLine | undefined) => (line ? (line.kind === "del" ? line.old : line.new) : undefined)
      const isBlendedSingle = picked.length === 2 && picked[0].kind === "del" && picked[1].kind === "add"
      const start = isBlendedSingle ? picked[1].new : numOf(picked[0])
      const end = numOf(picked[picked.length - 1])
      const label =
        start !== undefined && end !== undefined
          ? start === end
            ? `L${start}`
            : `L${start}–${end}`
          : `${picked.length}L`
      return { from, to, picked, label }
    }
    const selectionFor = (path: string) => {
      const sel = lineSelection()
      return sel && sel.path === path ? sel : undefined
    }
    let panelRef: HTMLDivElement | undefined
    const startLineSelect = (
      path: string,
      index: number,
      all: readonly DiffLine[],
      shift: boolean,
      fromIndex?: number,
    ) => {
      window.getSelection()?.removeAllRanges()
      panelRef?.focus({ preventScroll: true })
      setCommentOpen(false)
      const current = selectionFor(path)
      if (shift && current) {
        setLineSelection({ ...current, focus: index, lines: all })
        return
      }
      const anchor = fromIndex ?? index
      setDraggingPath(path)
      if (current) {
        const from = Math.min(current.anchor, current.focus)
        const to = Math.max(current.anchor, current.focus)
        // A press inside the selection clears it on release, unless the pointer drags off to start a new range.
        if (from <= anchor && index <= to) {
          pendingClear = { anchor, index }
          return
        }
      }
      setLineSelection({ path, anchor, focus: index, lines: all })
    }
    const extendLineSelect = (path: string, index: number, all: readonly DiffLine[]) => {
      if (draggingPath() !== path) return
      const current = selectionFor(path)
      if (!current) return
      if (pendingClear) {
        if (pendingClear.index === index) return
        const anchor = pendingClear.anchor
        pendingClear = undefined
        setLineSelection({ path, anchor, focus: index, lines: all })
        return
      }
      if (current.focus === index) return
      setLineSelection({ ...current, focus: index, lines: all })
    }
    const clearLineSelection = (path?: string) => {
      setLineSelection((current) => {
        if (!current || (path && current.path !== path)) return current
        setCommentOpen(false)
        return undefined
      })
    }
    createEffect(() => {
      void props.directory
      void workMode()
      void commitView()
      void turnView()
      setLineSelection(undefined)
      setCommentOpen(false)
    })
    const [query, setQuery] = createSignal("")
    const [folded, setFolded] = createStore<Record<string, boolean>>({})
    const [busy, setBusy] = createSignal(false)
    const [commitMsg, setCommitMsg] = createSignal("")
    const [polishingCommit, setPolishingCommit] = createSignal<CommitPlace>()
    const [drafting, setDrafting] = createSignal(false)
    const [committing, setCommitting] = createSignal<false | "commit" | "push">(false)
    let commitInputRef: HTMLTextAreaElement | undefined

    const updateCommitMsg = (value: string) => {
      setCommitMsg(value)
      if (value) commitDrafts.set(props.directory, value)
      else commitDrafts.delete(props.directory)
    }
    const stagedCount = createMemo(() => {
      void filesVersion()
      return untrack(() => changes.files.filter((file) => !!file.staged).length)
    })
    const unstagedFiles = createMemo(() => {
      void filesVersion()
      return untrack(() => changes.files.filter((file) => file.unstaged))
    })
    const canCommit = () =>
      stagedCount() > 0 && commitMsg().trim().length > 0 && !committing() && !busy() && !polishingCommit()
    const isMac = isMacPlatform(ctx.desktop?.os)
    const enterKeys = submitKeys(isMac)
    const shiftEnterKeys = submitKeys(isMac, true)
    const modEnter = keysLabel(enterKeys, isMac)
    const modShiftEnter = keysLabel(shiftEnterKeys, isMac)
    const commitDisabledReason = () => {
      if (polishingCommit()) return ctx.t("polish.pending")
      if (stagedCount() === 0) return ctx.t("changes.commit.needStage")
      if (!commitMsg().trim()) return ctx.t("changes.commit.needMessage")
      return undefined
    }

    // When an action started and the folder's state just before, for the report if it fails.
    const failureStart = () => ({
      directory: props.directory,
      at: Date.now(),
      state: deps.snapshot(props.directory),
    })
    const fixActions = (report: FailureReport) => [
      { label: ctx.t("git.fixInSession"), run: () => deps.fixFailure(report) },
    ]

    const draftCommitMessage = async () => {
      const rpc = deps.rpc()
      if (!rpc || drafting() || committing() || polishingCommit()) return
      setDrafting(true)
      try {
        const instructions = deps.commitInstructions()
        const res = (await rpc.gitDraftCommit({
          directory: props.directory,
          ...(instructions ? { instructions } : {}),
        })) as DraftCommitResult
        if (!res.ok) {
          ctx.toast.show({
            variant: "error",
            title: ctx.t("changes.commit.draftFailed"),
            description: res.output,
          })
          return
        }
        updateCommitMsg(res.message)
        queueMicrotask(() => {
          commitInputRef?.focus()
          if (commitInputRef) commitInputRef.selectionStart = commitInputRef.selectionEnd = res.message.length
        })
      } catch (cause) {
        ctx.toast.show({
          variant: "error",
          title: ctx.t("changes.commit.draftFailed"),
          description: cause instanceof Error ? cause.message : String(cause),
        })
      } finally {
        setDrafting(false)
      }
    }

    const submitCommit = async (push: boolean) => {
      const rpc = deps.rpc()
      const message = commitMsg().trim()
      if (!rpc || !canCommit()) return
      const directory = props.directory
      const branch = changes.branch
      const started = failureStart()
      const staged = changes.files.filter((file) => file.staged)
      const commitFailed = (output: string): FailureReport => ({
        ...started,
        action: `commit the ${stagedCount()} staged files${branch ? ` on ${branch}` : ""} with the commit message below${push ? ", then push" : ""}`,
        source: `${PANEL_SOURCE}: ${push ? "Commit & Push" : "Commit"}`,
        command: `git commit -m <the message below>${push ? `, then ${PUSH_COMMAND}` : ""}`,
        details: [
          ...(commitHookFailed(output) ? [{ label: "Diagnosis", text: "a Git hook rejected the commit" }] : []),
          { label: "Commit message", text: message },
          { label: "Staged files", text: fileList(staged) },
        ],
        output,
      })
      setCommitting(push ? "push" : "commit")
      try {
        const res = (await rpc.gitCommit({ directory, message, push })) as CommitResult
        if (res.committed) {
          updateCommitMsg("")
          await load()
          void loadCommits({ fresh: true })
          if (res.pushed) deps.pushed?.()
        }
        if (res.ok) {
          ctx.toast.show({
            title: ctx.t(res.pushed ? "changes.commit.committedAndPushed" : "changes.commit.committed"),
          })
        } else if (res.committed) {
          ctx.toast.show({
            variant: "error",
            title: ctx.t("changes.commit.pushFailed"),
            description: plainGitOutput(res.output),
            actions: fixActions({
              ...started,
              action: branch ? `push ${branch}` : "push the checked-out branch",
              source: `${PANEL_SOURCE}: Commit & Push`,
              command: PUSH_COMMAND,
              details: [
                {
                  label: "Already done",
                  text: "the commit succeeded locally, so the Git state above, read before it, is one commit behind; only the push after it failed",
                },
                { label: "Commit message", text: message },
              ],
              output: res.output,
            }),
          })
        } else {
          ctx.toast.show({
            variant: "error",
            title: ctx.t("changes.commit.failed"),
            description: plainGitOutput(res.output),
            actions: fixActions(commitFailed(res.output)),
          })
        }
      } catch (cause) {
        const output = cause instanceof Error ? cause.message : String(cause)
        ctx.toast.show({
          variant: "error",
          title: ctx.t("changes.commit.failed"),
          description: output,
          actions: fixActions(commitFailed(output)),
        })
      } finally {
        setCommitting(false)
      }
    }

    let generation = 0
    const fetchChanges = async (background = false) => {
      const rpc = deps.rpc()
      if (!rpc || prKey) return
      changesStale = false
      const current = ++generation
      const directory = props.directory
      // The panel shows the cached result for this folder, so the server can answer "unchanged" against its version.
      const shown = untrack(() => changes.loaded) ? getLru(changesCache, directory) : undefined
      try {
        const result = (await read(background ? "background" : "interactive", "gitChanges", () =>
          rpc.gitChanges({
            directory,
            ...(shown?.changes.version ? { since: shown.changes.version } : {}),
          }),
        )) as Changes
        if (current !== generation) return
        const unchanged = result.unchanged && shown
        if (unchanged) shown.at = Date.now()
        else putLru(changesCache, directory, { changes: result, at: Date.now() }, DIR_CACHE_MAX)
        // A list hidden while this refresh ran (see the working request) comes back once git confirms it.
        if (!unchanged || !untrack(() => changes.loaded)) {
          const fresh = unchanged ? shown.changes : result
          // Matching tens of thousands of entries against an empty list only costs time.
          batch(() => {
            const files = storeCopy(fresh.files)
            setChanges("files", changes.files.length ? reconcile(files, { key: "path" }) : files)
            setChanges({ loaded: true, branch: fresh.branch, total: fresh.total })
            bumpFiles()
          })
        }
        setError(undefined)
      } catch (cause) {
        if (current === generation) setError(cause instanceof Error ? cause.message : String(cause))
      }
      if (commitView()) void loadCommits({ poll: true })
    }
    // One refresh runs at a time: a status of a very large change can take seconds, and overlapping ones only slow
    // each other down. Requests meanwhile share a single follow-up, which resolves once it has the newer state.
    let running: Promise<void> | undefined
    let rerun: Promise<void> | undefined
    let lastLoadMs = 0
    const startLoad = (background = false) => {
      const started = performance.now()
      const task: Promise<void> = fetchChanges(background).finally(() => {
        lastLoadMs = performance.now() - started
        if (running === task) running = undefined
      })
      running = task
      return task
    }
    // `background` marks a poll, which waits behind reads you're looking at.
    const load = (background = false): Promise<void> => {
      if (!running) return startLoad(background)
      rerun ??= running.then(() => {
        rerun = undefined
        return load()
      })
      return rerun
    }

    let commitsGeneration = 0
    // A memo, so new PR details that keep the base (such as a new head commit) don't re-run what reads it.
    const commitBase = createMemo(() => preview()?.base ?? (deps.commitBase?.(props.directory) || undefined))
    const pullRequest = () => preview() ?? deps.pullRequest?.(props.directory)
    const prBaseSha = () => pullRequest()?.baseSha
    // `head` is the PR's head commit, absent for the folder's own branch; `baseSha` is GitHub's base commit.
    const commitsKey = (directory: string, base: string | undefined, head?: string, baseSha?: string) =>
      `${directory}\n${base ?? ""}\n${head ?? ""}\n${baseSha ?? ""}`
    // A preview's commits change only with its PR details, so polls leave them alone instead of asking GitHub again.
    // `fresh` (and a poll) asks for a list read after the call, as after a commit; otherwise a read already running for
    // the same commits is shared.
    const loadCommits = async (options?: { poll?: boolean; fresh?: boolean }) => {
      const rpc = deps.rpc()
      if (!rpc) return
      // Untracked, so the folder's load effect calling this doesn't re-run, and reset the view, on new PR details.
      const pr = untrack(preview)
      if (prKey && options?.poll) return
      commitsStale = false
      if (remote()) return loadRemote()
      if (prKey && !pr) return
      const current = ++commitsGeneration
      const base = commitBase()
      const baseSha = untrack(prBaseSha)
      const directory = props.directory
      const fresh = !!(options?.poll || options?.fresh)
      const lane: Lane = options?.poll ? "background" : "interactive"
      let head: string | undefined
      if (pr) {
        if (!untrack(() => commits())) setPreviewStatus({ fetching: true })
        const input = {
          directory,
          repo: pr.repo,
          number: pr.number,
          ...(pr.headSha ? { headSha: pr.headSha } : {}),
          ...(pr.base ? { base: pr.base } : {}),
          ...(pr.baseSha ? { baseSha: pr.baseSha } : {}),
        }
        const fetched = (await commitReads
          .run(`gitFetchPr\n${JSON.stringify(input)}`, () => read(lane, "gitFetchPr", () => rpc.gitFetchPr(input)), {
            fresh,
          })
          .catch((cause: unknown) => ({ ok: false, reason: "error", output: String(cause) }))) as PrFetch
        if (current !== commitsGeneration) return
        if (!fetched.ok) {
          setPreviewStatus({
            error:
              fetched.reason !== "mismatch"
                ? `${ctx.t("changes.previewFailed", { number: pr.number })}\n${fetched.output}`
                : fetched.output
                  ? ctx.t("changes.previewMismatch", { number: pr.number, other: pr.repo, repo: fetched.output })
                  : ctx.t("review.noRepo"),
          })
          return
        }
        head = fetched.head
      }
      setPreviewStatus(undefined)
      const input = {
        directory,
        ...(base ? { base } : {}),
        ...(baseSha ? { baseSha } : {}),
        ...(head ? { head } : {}),
      }
      const result = (await commitReads
        .run(`gitCommits\n${JSON.stringify(input)}`, () => read(lane, "gitCommits", () => rpc.gitCommits(input)), {
          fresh,
        })
        .catch(() => undefined)) as BranchCommits | undefined
      if (current !== commitsGeneration) return
      if (!result) {
        if (pr) setPreviewStatus({ error: ctx.t("changes.previewFailed", { number: pr.number }) })
        return
      }
      // Under the head the commits were measured to, which is GitHub's latest even when the details known were older.
      putLru(commitsCache, commitsKey(directory, base, head, baseSha), result, DIR_CACHE_MAX)
      setCommits(result)
      // A commit that left the branch (amend, rebase) falls back to all commits, and no commits to the working copy.
      // A preview keeps "all" even when empty, as it has no working copy to fall back to.
      const view = commitView()
      if (view && view !== "all" && !result.commits.some((entry) => entry.sha === view)) setCommitView("all")
      if (commitView() && result.commits.length === 0 && !pr) setCommitView(undefined)
      if (!pr) {
        const shas = new Set(result.commits.map((entry) => entry.sha))
        deps.scrollSpots.prune?.(untrack(spotKey), (kept) => !kept.startsWith("commit:") || shas.has(kept.slice(7)))
      }
    }

    // A range is between two commit SHAs, so its files never change and are kept across panel mounts.
    createEffect(() => {
      const target = range()
      if (!target) return
      const key = `${props.directory}\n${target.from}\n${target.to}`
      if (rangeFiles.key === key) return
      const show = (range: { files: ChangedFile[]; total: number }) =>
        batch(() => {
          setRangeFiles("files", reconcile(storeCopy(range.files), { key: "path" }))
          setRangeFiles({ key, view: untrack(rangeView), total: range.total })
          bumpFiles()
        })
      const cached = getLru(rangeFilesCache, key)
      if (cached) return show(cached)
      const rpc = deps.rpc()
      if (!rpc) return
      let cancelled = false
      onCleanup(() => (cancelled = true))
      const directory = props.directory
      read("interactive", "gitRangeFiles", () => rpc.gitRangeFiles({ directory, ...target }))
        .then((result) => {
          if (cancelled) return
          const range = result as { files: ChangedFile[]; total: number }
          putLru(rangeFilesCache, key, range, DIR_CACHE_MAX)
          show(range)
        })
        .catch((cause: unknown) => !cancelled && setError(cause instanceof Error ? cause.message : String(cause)))
    })
    const [turnFiles, setTurnFiles] = createStore<{ loaded: boolean; files: ChangedFile[] }>({
      loaded: false,
      files: [],
    })
    const [turnPatches, setTurnPatches] = createSignal<Record<string, string>>({})
    let turnGeneration = 0
    const loadTurn = async () => {
      const source = deps.lastTurn
      if (!source) return
      const current = ++turnGeneration
      try {
        const list = await source.load(props.sessionID)
        if (current !== turnGeneration) return
        const files: ChangedFile[] = list.map((file) => ({
          path: file.path,
          staged: file.status,
          stagedAdded: file.added,
          stagedDeleted: file.deleted,
          unstagedAdded: 0,
          unstagedDeleted: 0,
          binary: false,
        }))
        batch(() => {
          setTurnPatches(Object.fromEntries(list.map((file) => [file.path, file.patch])))
          setTurnFiles("files", reconcile(files, { key: "path" }))
          setTurnFiles("loaded", true)
          bumpFiles()
        })
        if (turnView()) setError(undefined)
      } catch (cause) {
        if (current === turnGeneration && turnView()) setError(cause instanceof Error ? cause.message : String(cause))
      }
    }
    createEffect(() => {
      const source = deps.lastTurn
      if (!turnView() || !source) return
      const sessionID = props.sessionID
      void untrack(loadTurn)
      onCleanup(source.watch(sessionID, () => void loadTurn()))
    })
    // A PR without a local clone: its files and patches as GitHub lists them, at `headSha`.
    const [remoteFiles, setRemoteFiles] = createStore<{
      loaded: boolean
      files: ChangedFile[]
      headSha?: string
      truncated: boolean
    }>({ loaded: false, files: [], truncated: false })
    const [remotePatches, setRemotePatches] = createSignal<Record<string, string | undefined>>({})
    let remoteGeneration = 0
    const showRemote = (result: PrFilePatches) => {
      const files: ChangedFile[] = result.files.map((file) => ({
        path: file.path,
        ...(file.oldPath ? { oldPath: file.oldPath } : {}),
        staged: file.status,
        stagedAdded: file.added,
        stagedDeleted: file.deleted,
        unstagedAdded: 0,
        unstagedDeleted: 0,
        binary: false,
        ...(result.headSha ? { stamp: result.headSha } : {}),
      }))
      batch(() => {
        setRemotePatches(Object.fromEntries(result.files.map((file) => [file.path, file.patch])))
        setRemoteFiles("files", reconcile(files, { key: "path" }))
        setRemoteFiles({ loaded: true, headSha: result.headSha, truncated: result.truncated })
        bumpFiles()
      })
    }
    // What this PR showed last stays up while GitHub is asked again.
    async function loadRemote() {
      const rpc = deps.rpc()
      const pr = props.pr
      if (!rpc || !pr) return
      const key = prRefKey(pr).toLowerCase()
      const current = ++remoteGeneration
      const cached = untrack(() => remoteFiles.loaded) ? undefined : getLru(remoteCache, key)
      if (cached) showRemote(cached)
      else if (!untrack(() => remoteFiles.loaded)) setPreviewStatus({ fetching: true })
      const result = (await read("interactive", "githubPrFiles", () =>
        rpc.githubPrFiles({ repo: pr.repo, number: pr.number }),
      ).catch((cause: unknown) => ({
        ok: false,
        output: String(cause),
        files: [],
        truncated: false,
      }))) as PrFilePatches
      if (current !== remoteGeneration) return
      if (!result.ok) {
        setPreviewStatus({ error: `${ctx.t("changes.previewFailed", { number: pr.number })}\n${result.output}` })
        return
      }
      setPreviewStatus(undefined)
      putLru(remoteCache, key, result, REMOTE_CACHE_MAX)
      showRemote(result)
    }
    const rangeLoaded = () => {
      const target = range()
      return !!target && rangeFiles.key === `${props.directory}\n${target.from}\n${target.to}`
    }
    // A new commit on the branch moves "all commits" to a new range; its files stay up until the new ones arrive
    // rather than the panel blanking to "Loading". Picking another commit or folder still waits for its own.
    const rangeShown = () => rangeLoaded() || (!!rangeFiles.key && !!commitView() && rangeFiles.view === rangeView())

    // A working request waits for git rather than showing the cached list, which may not match the count clicked.
    const workingPending = () => {
      const req = untrack(() => deps.workingTarget?.())
      return !!req && req.sessionID === untrack(() => props.sessionID) && req.seq !== lastWorkingSeq
    }
    let directoryShown: string | undefined
    let sessionShown: string | undefined
    // Reads skipped while the panel was off screen, made once it's shown.
    let changesStale = false
    let commitsStale = false
    createEffect(() => {
      const directory = props.directory
      const cached = getLru(changesCache, directory)
      if (cached && Date.now() - cached.at > CHANGES_CACHE_SHOWN_MS) changesCache.delete(directory)
      const cachedChanges = workingPending() ? undefined : changesCache.get(directory)?.changes
      if (cachedChanges) {
        setChanges("files", reconcile(storeCopy(cachedChanges.files), { key: "path" }))
        setChanges({ loaded: true, branch: cachedChanges.branch, total: cachedChanges.total })
        bumpFiles()
      } else {
        setChanges({ loaded: false, branch: undefined, files: [], total: 0 })
        bumpFiles()
      }
      // A PR's commits are only known for its head; the folder's own commits are cached without one.
      const head = untrack(preview)?.headSha
      setCommits(
        prKey && !head
          ? undefined
          : getLru(commitsCache, commitsKey(directory, untrack(commitBase), head, untrack(prBaseSha))),
      )
      // This effect also re-runs when the RPC client or commit base changes (startLoad and loadCommits read them); only
      // the session moving to another folder drops the commit view, so the one restored for a session survives.
      const sessionID = untrack(() => props.sessionID)
      if (directoryShown !== undefined && directoryShown !== directory && sessionShown === sessionID)
        setCommitView(undefined)
      directoryShown = directory
      sessionShown = sessionID
      setSelected(undefined)
      setCommitMsg(commitDrafts.get(directory) ?? "")
      minimapMarks.clear()
      setMinimapVer((v) => v + 1)
      gapStates.clear()
      chunkMemory.clear()
      setForcedFiles(reconcile({}))
      setSvgPreviews(reconcile({}))
      // A refresh still running for the previous folder would only delay this one; its result is discarded anyway.
      // A panel that isn't on screen shows what's cached and reads git once it is (below).
      if (untrack(visible)) {
        void startLoad()
        void loadCommits()
      } else {
        changesStale = true
        commitsStale = true
      }
    })
    createEffect(
      on(visible, (shown) => {
        if (!shown) return
        if (changesStale) void load()
        if (commitsStale) void loadCommits()
      }),
    )
    // Polls stay at least POLL_BACKOFF refresh durations apart, so slow repositories aren't kept busy refreshing.
    let pollTimer: ReturnType<typeof setTimeout> | undefined
    let polling = true
    const schedulePoll = () => {
      pollTimer = setTimeout(
        async () => {
          if (!document.hidden && visible()) await load(true)
          if (polling) schedulePoll()
        },
        Math.max(POLL_MS, lastLoadMs * POLL_BACKOFF),
      )
    }
    schedulePoll()
    onCleanup(() => {
      polling = false
      clearTimeout(pollTimer)
    })
    createEffect(() => {
      const rpc = deps.rpc()
      if (!rpc) return
      onCleanup(
        rpc.events.on("changed", (event) => {
          if (event.data.directory !== props.directory) return
          if (untrack(visible)) void load()
          else changesStale = true
        }),
      )
    })

    const [filters, setFilters] = createStore({ deleted: true, tests: true, generated: true })
    const [filterOpen, setFilterOpen] = createSignal(false)
    const hasFilter = () => !filters.deleted || !filters.tests || !filters.generated
    const resetFilters = () => setFilters({ deleted: true, tests: true, generated: true })

    const files = () =>
      remote() ? remoteFiles.files : turnView() ? turnFiles.files : commitView() ? rangeFiles.files : changes.files
    // Changed files past the server's listing limit, which the panel can't show.
    const unlisted = () => {
      if (turnView() || remote()) return 0
      const source = commitView() ? rangeFiles : changes
      return Math.max(0, source.total - source.files.length)
    }
    const modeFiles = createMemo(() => {
      void filesVersion()
      const currentMode = mode()
      const list = files()
      return untrack(() => list.filter((file) => inMode(file, currentMode)))
    })
    const filterCounts = createMemo(() => {
      const currentMode = mode()
      const list = modeFiles()
      return untrack(() => {
        let deleted = 0
        let tests = 0
        let generated = 0
        for (const file of list) {
          if (statusOf(file, currentMode) === "D") deleted++
          if (isTestPath(file.path)) tests++
          if (isGeneratedPath(file.path)) generated++
        }
        return { deleted, tests, generated }
      })
    })
    const visibleFiles = createMemo(() => {
      const currentMode = mode()
      const needle = query().trim().toLowerCase()
      const { deleted, tests, generated } = filters
      const list = modeFiles()
      if (deleted && tests && generated && !needle) return list
      return untrack(() =>
        list.filter((file) => {
          if (!deleted && statusOf(file, currentMode) === "D") return false
          if (!tests && isTestPath(file.path)) return false
          if (!generated && isGeneratedPath(file.path)) return false
          return !needle || lowerPath(file).includes(needle)
        }),
      )
    })
    // Rebuilt only when the set of listed paths changes; counts and staging update in place.
    const tree = createMemo(
      () => {
        const list = visibleFiles()
        return untrack(() => buildTree(list))
      },
      undefined,
      { equals: samePaths },
    )
    // Each working-copy mode's line totals, worked out in one pass.
    const modeTotals = createMemo(() => {
      void filesVersion()
      return untrack(() => {
        const sums = Object.fromEntries(MODES.map((target) => [target, { added: 0, deleted: 0 }])) as Record<
          WorkMode,
          { added: number; deleted: number }
        >
        for (const file of changes.files) {
          for (const target of MODES) {
            if (!inMode(file, target)) continue
            const counts = countsIn(file, target)
            sums[target].added += counts.added
            sums[target].deleted += counts.deleted
          }
        }
        return sums
      })
    })
    const totals = (target: WorkMode) => modeTotals()[target]

    const listed = createMemo(() => filesUnder(tree()))
    // Paths never change for a file, so they are read once without subscribing to each.
    const listedPaths = createMemo(() => {
      const list = listed()
      return untrack(() => list.map((file) => file.path))
    })
    const [collapsedFiles, setCollapsedFiles] = createStore<Record<string, boolean>>({})
    const [showAllLines, setShowAllLines] = createSignal(false)
    const contextStep = () => {
      const saved = deps.prefs.contextLines()
      const exact = CONTEXT_STEPS.indexOf(saved as (typeof CONTEXT_STEPS)[number])
      if (exact !== -1) return exact
      const next = CONTEXT_STEPS.findIndex((step) => step >= saved)
      return next === -1 ? CONTEXT_STEPS.length - 1 : next
    }
    const contextLines = () => CONTEXT_STEPS[contextStep()]
    const lessContext = () => {
      if (showAllLines()) setShowAllLines(false)
      else deps.prefs.setContextLines(CONTEXT_STEPS[Math.max(0, contextStep() - 1)])
    }
    const moreContext = () =>
      deps.prefs.setContextLines(CONTEXT_STEPS[Math.min(CONTEXT_STEPS.length - 1, contextStep() + 1)])
    // Below NARROW_WIDTH the file list is dropped so the diffs keep the full width; below SPLIT_MIN_WIDTH a saved
    // split layout shows as unified until the panel widens again.
    const [panelWidth, setPanelWidth] = createSignal(Infinity)
    const narrow = () => panelWidth() < NARROW_WIDTH
    const splitPaused = () => deps.prefs.layout() === "split" && panelWidth() < SPLIT_MIN_WIDTH
    const layout = () => (splitPaused() ? "unified" : deps.prefs.layout())
    const observeWidth = (element: HTMLElement) => {
      const observer = new ResizeObserver(([entry]) => setPanelWidth(entry.contentRect.width))
      observer.observe(element)
      onCleanup(() => observer.disconnect())
    }
    const treeShown = () => deps.fileList.shown() && !narrow()
    // The docked commit box floats over the diffs, which pad their end by its height so the last lines scroll clear.
    const [dockHeight, setDockHeight] = createSignal(0)
    const observeDock = (element: HTMLElement) => {
      const observer = new ResizeObserver(() => setDockHeight(element.offsetHeight))
      observer.observe(element)
      onCleanup(() => {
        observer.disconnect()
        setDockHeight(0)
      })
    }
    const filesToggleLabel = () => (deps.fileList.shown() ? "changes.hideFiles" : "changes.showFiles")
    const splitTooltip = () =>
      splitPaused()
        ? ctx.t("changes.splitPaused")
        : ctx.t(deps.prefs.layout() === "split" ? "changes.unified" : "changes.split")

    const allCollapsed = () => listedPaths().length > 0 && listedPaths().every((path) => collapsedFiles[path])
    const toggleAll = () => {
      const collapse = !allCollapsed()
      setCollapsedFiles(Object.fromEntries(listedPaths().map((path) => [path, collapse])))
    }
    const [scroller, setScroller] = createSignal<HTMLElement>()
    const [scrollViewport, setScrollViewport] = createSignal({ top: 0, height: 0 })
    const [scrollHeight, setScrollHeight] = createSignal(0)
    // A PR tab's diff is the same whichever folder it's read from, so its place, collapsed files and viewed seeding
    // follow the PR rather than the folder and survive a move to a local clone.
    const spotKey = () => (prKey ? `${props.sessionID}\n${prKey}` : `${props.sessionID}\n${props.directory}`)
    // Each view of a session keeps its own spot.
    const spotView = () => {
      const pr = previewKey()
      if (pr) return `pr:${pr}`
      if (turnView()) return "turn"
      const commit = commitView()
      if (commit) return commit === "all" ? "commits" : `commit:${commit}`
      return workMode()
    }
    // Whether the listed files are the view's own rather than another view's, still shown while its own load.
    const listReady = () =>
      remote() ? remoteFiles.loaded : turnView() ? turnFiles.loaded : commitView() ? rangeShown() : changes.loaded
    const pathIndex = createMemo(() => {
      const list = listed()
      return untrack(() => new Map(list.map((file, index) => [file.path, index])))
    })

    // What the diff column keeps at its top. The person scrolling replaces it with what's on screen; otherwise it's
    // placed again whenever the layout around it changes, so diffs loading, sections being measured, settings and
    // files changing don't move what's on screen. A view's anchor starts as its saved spot, placed once its files are
    // listed (`pending` until then), and kept until the person scrolls, however long its diffs take to load.
    let anchor: ScrollSpot = { offset: 0, top: 0 }
    let anchorFor: { key: string; view: string } | undefined
    let pending = true
    // The files listed when the anchor's file was last found, so a file that leaves is followed by the next one.
    let anchorFiles: { files: ChangedFile[]; index: number } | undefined
    // The scroll position last written or seen. A scroll to anywhere else is the person's (or the browser bringing
    // something into view for them), and takes its anchor from what's on screen.
    let expected = 0
    // While a jump glides to its target, the scroll events it causes don't replace the anchor it set.
    let gliding: (() => void) | undefined
    const lineAnchors = new Map<string, LineAnchor>()
    const contentTopOf = (root: HTMLElement, element: HTMLElement) =>
      element.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop
    const saveAnchor = () => {
      if (anchorFor && !pending) deps.scrollSpots.set(anchorFor.key, anchorFor.view, { ...anchor })
    }
    /** Loads the anchor of the view now shown, when it's another view than the anchor belongs to. */
    const anchorView = () => {
      const key = untrack(spotKey)
      const view = untrack(spotView)
      if (anchorFor?.key === key && anchorFor.view === view) return
      anchorFor = { key, view }
      anchor = deps.scrollSpots.get(key, view) ?? { offset: 0, top: 0 }
      anchorFiles = undefined
      pending = true
    }
    /** The file and line at the top of the view. */
    const locate = (root: HTMLElement): ScrollSpot | undefined => {
      const { files, offsets } = untrack(sectionModel)
      if (files.length === 0) return undefined
      const top = root.scrollTop
      let index = Math.min(files.length - 1, sectionAt(offsets, top))
      // Mounted sections can differ from the model until they're measured; the DOM has the last word.
      for (let step = 0; step < 4; step++) {
        const section = sections.get(files[index].path)
        if (!section?.isConnected) break
        const start = contentTopOf(root, section)
        if (top < start && index > 0) index--
        else if (top >= start + section.offsetHeight && index < files.length - 1) index++
        else break
      }
      const path = files[index].path
      const section = sections.get(path)
      const start = section?.isConnected ? contentTopOf(root, section) : offsets[index]
      const spot: ScrollSpot = { path, offset: top - start, top }
      const at = unwrap(collapsedFiles)[path] ? undefined : lineAnchors.get(path)?.locate()
      if (at) {
        spot.line = at.line
        spot.lineOffset = at.within
      }
      anchorFiles = { files, index }
      return spot
    }
    /** The listed file to show once the anchor's file has left the list: the next one still listed, else the last. */
    const followerOf = (path: string) => {
      const before = anchorFiles
      if (!before) return undefined
      const listedNow = untrack(pathIndex)
      const at =
        before.files[before.index]?.path === path ? before.index : before.files.findIndex((f) => f.path === path)
      if (at === -1) return undefined
      for (let i = at + 1; i < before.files.length; i++)
        if (listedNow.has(before.files[i].path)) return { path: before.files[i].path, end: false }
      for (let i = at - 1; i >= 0; i--)
        if (listedNow.has(before.files[i].path)) return { path: before.files[i].path, end: true }
      return undefined
    }
    // Mounted sections are measured before placing, rather than when the resize observer next reports them, so the
    // offsets the windows are worked out from agree with the DOM the anchor is placed in.
    // Only sections up to the anchor's can move it.
    const measureMounted = () => {
      const order = untrack(pathIndex)
      const last = anchor.path === undefined ? -1 : (order.get(anchor.path) ?? -1)
      let changed = false
      const collapsed = unwrap(collapsedFiles)
      for (const [path, element] of sections) {
        const index = order.get(path)
        if (index === undefined || index > last || !element.isConnected || collapsed[path]) continue
        lineAnchors.get(path)?.measure()
        if (sectionHeights.has(path) && element.querySelector(".wcp-placeholder")) continue
        // Fractional, as the resize observer reports it, so the two don't keep correcting each other.
        const height = element.getBoundingClientRect().height
        if (height === 0 || sectionHeights.get(path) === height) continue
        sectionHeights.set(path, height)
        changed = true
      }
      if (changed) setHeightsVersion((v) => v + 1)
    }
    /** Where to scroll to put the anchor at the top. */
    const anchorTarget = (root: HTMLElement) => {
      measureMounted()
      const model = untrack(sectionModel)
      if (model.files.length === 0) return undefined
      if (anchor.path === undefined) return anchor.top
      let index = untrack(pathIndex).get(anchor.path)
      if (index === undefined) {
        const follower = followerOf(anchor.path)
        if (!follower) return anchor.top
        anchor = { path: follower.path, offset: follower.end ? Number.MAX_SAFE_INTEGER : 0, top: anchor.top }
        saveAnchor()
        index = untrack(pathIndex).get(follower.path)!
      }
      anchorFiles = { files: model.files, index }
      const path = anchor.path!
      const collapsed = !!unwrap(collapsedFiles)[path]
      if (!collapsed && anchor.line) {
        const y = lineAnchors.get(path)?.place(anchor.line, anchor.lineOffset ?? 0)
        if (y !== undefined) return y
      }
      const section = sections.get(path)
      const mounted = !!section?.isConnected
      const start = mounted ? contentTopOf(root, section!) : model.offsets[index]
      const height = mounted ? section!.offsetHeight : model.offsets[index + 1] - model.offsets[index]
      // A file collapsed while you were inside it keeps its header at the top.
      const offset = collapsed && anchor.offset >= FILE_HEAD_HEIGHT ? 0 : anchor.offset
      // Staying inside an estimated section keeps it at the top, so it mounts and is placed again by its real height.
      return start + Math.max(0, Math.min(offset, height - 1))
    }
    // Writes since the last frame. Placing settles in a few; a layout that keeps moving under the anchor waits for
    // the next frame rather than looping without painting.
    let writes = 0
    let writesFrame = 0
    const write = (root: HTMLElement, y: number) => {
      const max = Math.max(0, root.scrollHeight - root.clientHeight)
      const target = Math.max(0, Math.min(max, y))
      if (Math.abs(root.scrollTop - target) >= 1) {
        if (!writesFrame)
          writesFrame = requestAnimationFrame(() => {
            const capped = writes > MAX_WRITES_PER_FRAME
            writes = 0
            writesFrame = 0
            if (capped) place()
          })
        if (++writes > MAX_WRITES_PER_FRAME) return
        root.scrollTop = target
      }
      expected = root.scrollTop
      // Windows follow before the frame paints, so the rows at the new spot mount and the anchor is placed exactly.
      // Not synchronously: the window's own effects place the anchor again, which would nest updates without end.
      if (viewportQueued) return
      viewportQueued = true
      queueMicrotask(() => {
        viewportQueued = false
        const top = root.scrollTop
        const height = root.clientHeight
        if (height > 0)
          setScrollViewport((prev) => (prev.top === top && prev.height === height ? prev : { top, height }))
      })
    }
    let viewportQueued = false
    // Set while the column is hidden, which resets its scroll position without the person scrolling.
    let hidden = false
    /** Takes the anchor from what's on screen when the column has moved since it was last written or seen. */
    const noticeScroll = (root: HTMLElement) => {
      const now = root.scrollTop
      if (Math.abs(now - expected) < 1) return
      // Content shrinking below the view can pull the column up to its new end; the anchor waits for it to grow.
      const clamped = expected > now && now >= root.scrollHeight - root.clientHeight - 1
      expected = now
      if (clamped || pending || gliding) return
      const at = locate(root)
      if (!at) return
      anchor = at
      saveAnchor()
    }
    let placing = false
    let again = false
    /** Puts the anchor back at the top after a layout change. */
    const place = () => {
      const root = untrack(scroller)
      if (!root) return
      if (root.clientHeight === 0) return void (hidden = true)
      anchorView()
      if (pending) return restore()
      if (gliding) return
      if (placing) return void (again = true)
      // The person may have scrolled since the last scroll event; their spot wins over the one placed before it.
      if (hidden) {
        hidden = false
        expected = root.scrollTop
      } else noticeScroll(root)
      placing = true
      try {
        let y: number | undefined
        for (let round = 0; round < 8; round++) {
          again = false
          y = anchorTarget(root)
          if (y !== undefined) write(root, y)
          if (!again) break
        }
        const path = anchor.path
        const section = path ? sections.get(path) : undefined
        if (!path || y === undefined || Math.abs(root.scrollTop - y) >= 1 || !section?.isConnected) return
        if (anchor.line) {
          // The offset is the fallback until the diff is back, so it follows where the line was placed.
          const offset = root.scrollTop - contentTopOf(root, section)
          if (Math.abs(offset - anchor.offset) < 1) return
          anchor = { ...anchor, offset, top: root.scrollTop }
          saveAnchor()
        } else if (anchor.offset >= FILE_HEAD_HEIGHT && !unwrap(collapsedFiles)[path]) {
          // An anchor that only has an offset, from a section that hadn't loaded, takes the line now shown there.
          const at = locate(root)
          if (at?.path === path && at.line && Math.abs(at.offset - anchor.offset) < 1) {
            anchor = at
            saveAnchor()
          }
        }
      } finally {
        placing = false
      }
    }
    // Diffs report their changes one by one as an update renders them; placing once after all of them is enough.
    let placeQueued = false
    const placeSoon = () => {
      if (placeQueued) return
      placeQueued = true
      queueMicrotask(() => {
        placeQueued = false
        place()
      })
    }
    /** Places a view's saved spot once the panel shows and its files are listed. */
    const restore = () => {
      const root = untrack(scroller)
      if (!pending || !root || root.clientHeight === 0) return
      if (!untrack(listReady) || untrack(sectionModel).files.length === 0) return
      pending = false
      anchorFiles = undefined
      place()
    }
    /** Makes `spot` the anchor and scrolls to it, gliding there when `smooth`. */
    const scrollToSpot = (spot: ScrollSpot, smooth = false) => {
      const root = untrack(scroller)
      anchorView()
      pending = false
      anchor = spot
      saveAnchor()
      gliding?.()
      if (!root) return
      if (!smooth || prefersReducedMotion()) return place()
      const y = anchorTarget(root)
      if (y === undefined) return
      const stop = () => {
        clearTimeout(timer)
        root.removeEventListener("scrollend", finish)
        for (const type of SCROLL_INPUT_EVENTS) root.removeEventListener(type, interrupt)
        if (gliding === stop) gliding = undefined
      }
      const finish = () => {
        stop()
        place()
      }
      // Input during the glide hands the column back to the person: their next scroll takes a new anchor.
      const interrupt = () => {
        stop()
        expected = Number.NaN
      }
      const timer = setTimeout(finish, GLIDE_MAX_MS)
      root.addEventListener("scrollend", finish)
      for (const type of SCROLL_INPUT_EVENTS) root.addEventListener(type, interrupt, { passive: true })
      gliding = stop
      root.scrollTo({ top: y, behavior: "smooth" })
    }
    onCleanup(() => gliding?.())
    /** Marking the file you're reading viewed moves on to the next one, whose header takes the top. */
    const moveOnFrom = (path: string) => {
      anchorView()
      if (pending || anchor.path !== path) return
      const index = untrack(pathIndex).get(path)
      const next = index === undefined ? undefined : untrack(listed)[index + 1]
      if (!next) return
      anchor = { path: next.path, offset: 0, top: anchor.top }
      saveAnchor()
    }
    /** Scrolls to `y` as if the person had, taking the anchor from what lands at the top. */
    const scrollForPerson = (y: number) => {
      const root = untrack(scroller)
      if (!root || root.clientHeight === 0) return
      anchorView()
      pending = false
      gliding?.()
      write(root, y)
      const at = locate(root)
      if (!at) return
      anchor = at
      saveAnchor()
    }
    // Which files are collapsed belongs to the session shown; loaded before its spot, which depends on the heights.
    let collapsedKey: string | undefined
    const keepCollapsed = () => {
      if (collapsedKey) putLru(collapsedMemory, collapsedKey, { ...unwrap(collapsedFiles) }, DIR_CACHE_MAX)
    }
    createEffect(
      on(spotKey, (key) => {
        keepCollapsed()
        collapsedKey = key
        setCollapsedFiles(reconcile({ ...(collapsedMemory.get(key) ?? {}) }))
      }),
    )
    onCleanup(keepCollapsed)
    createEffect(
      on([spotKey, spotView], () => {
        anchorView()
        // Sessions in one folder share the listed files, so nothing else may change to trigger the restore.
        queueMicrotask(restore)
      }),
    )
    // Share one rAF-coalesced scroll + resize listener across all virtualized diffs in the panel.
    createEffect(() => {
      const root = scroller()
      if (!root) return
      expected = root.scrollTop
      let raf = 0
      const sync = () => {
        const height = root.clientHeight
        if (height === 0) return
        const top = root.scrollTop
        setScrollViewport((prev) => (prev.top === top && prev.height === height ? prev : { top, height }))
        setScrollHeight(root.scrollHeight)
      }
      const schedule = () => {
        if (raf) return
        raf = requestAnimationFrame(() => {
          raf = 0
          sync()
        })
      }
      // The anchor is taken at once, so a switch away before the next frame still keeps the latest spot.
      const onScroll = () => {
        if (root.clientHeight === 0) return void (hidden = true)
        anchorView()
        if (hidden) place()
        else noticeScroll(root)
        schedule()
      }
      const onResize = () => {
        place()
        schedule()
      }
      sync()
      place()
      root.addEventListener("scroll", onScroll, { passive: true })
      const observer = new ResizeObserver(onResize)
      observer.observe(root)
      onCleanup(() => {
        if (raf) cancelAnimationFrame(raf)
        root.removeEventListener("scroll", onScroll)
        observer.disconnect()
      })
    })
    // Hovering an identifier marks every use of it in that file with the CSS Custom Highlight API, so no row re-renders.
    createEffect(() => {
      const root = scroller()
      const registry = typeof CSS !== "undefined" && "highlights" in CSS ? CSS.highlights : undefined
      if (!root || !registry || typeof Highlight === "undefined") return
      let current = ""
      let currentLines: Element | undefined
      let currentAnchor: Node | undefined
      let raf = 0
      let last: PointerEvent | undefined
      const clear = () => {
        if (!current) return
        registry.delete(IDENT_HIGHLIGHT)
        current = ""
      }
      const update = () => {
        raf = 0
        const event = last
        if (!event || event.buttons !== 0 || !(event.target instanceof Element)) return clear()
        const lines = event.target.closest(".wcp-code")?.closest(".wcp-lines")
        const caret = lines ? caretAt(event.clientX, event.clientY) : undefined
        if (!lines || !caret || caret.node.nodeType !== Node.TEXT_NODE) return clear()
        const text = caret.node.textContent ?? ""
        let start = caret.offset
        let end = caret.offset
        while (start > 0 && IDENT_CHAR.test(text[start - 1])) start--
        while (end < text.length && IDENT_CHAR.test(text[end])) end++
        const word = text.slice(start, end)
        if (word.length < 2 || /^\d/.test(word) || IDENT_STOPWORDS.has(word)) return clear()
        // Caret lookups snap to the nearest character, so only count the word when the pointer is actually over it.
        const probe = document.createRange()
        probe.setStart(caret.node, start)
        probe.setEnd(caret.node, end)
        const rect = probe.getBoundingClientRect()
        const inside =
          event.clientX >= rect.left - 1 &&
          event.clientX <= rect.right + 1 &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom
        if (!inside) return clear()
        // Syntax highlighting replaces row HTML after first paint, which detaches the old ranges.
        if (current === word && currentLines === lines && currentAnchor?.isConnected) return
        const pattern = new RegExp(`(?<![\\w$])${escapeRegExp(word)}(?![\\w$])`, "g")
        const ranges: Range[] = []
        const walker = document.createTreeWalker(lines, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node && ranges.length < MAX_IDENT_RANGES; node = walker.nextNode()) {
          if (!node.parentElement?.closest(".wcp-code")) continue
          const value = node.textContent ?? ""
          if (!value.includes(word)) continue
          pattern.lastIndex = 0
          for (let match = pattern.exec(value); match; match = pattern.exec(value)) {
            const range = document.createRange()
            range.setStart(node, match.index)
            range.setEnd(node, match.index + word.length)
            ranges.push(range)
          }
        }
        registry.set(IDENT_HIGHLIGHT, new Highlight(...ranges))
        current = word
        currentLines = lines
        currentAnchor = ranges[0]?.startContainer
      }
      const onMove = (event: PointerEvent) => {
        last = event
        if (!raf) raf = requestAnimationFrame(update)
      }
      root.addEventListener("pointermove", onMove, { passive: true })
      root.addEventListener("pointerleave", clear)
      // Virtualized rows remount while scrolling, which would leave ranges pointing at detached nodes.
      root.addEventListener("scroll", clear, { passive: true })
      onCleanup(() => {
        if (raf) cancelAnimationFrame(raf)
        root.removeEventListener("pointermove", onMove)
        root.removeEventListener("pointerleave", clear)
        root.removeEventListener("scroll", clear)
        clear()
      })
    })
    // Grouped tabs hide via display:none when another tab is selected; the anchor is placed again when returning.
    createEffect(() => {
      if (!visible()) return
      const root = scroller()
      if (!root) return
      queueMicrotask(() => {
        if (root.clientHeight === 0) return
        place()
        const top = root.scrollTop
        const height = root.clientHeight
        setScrollViewport((prev) => (prev.top === top && prev.height === height ? prev : { top, height }))
      })
    })
    // Only the file sections near the viewport are mounted; spacers stand in for the rest, sized from each section's
    // last measured height, or an estimate until it has been on screen, so a change to thousands of files keeps a
    // small DOM.
    const sections = new Map<string, HTMLElement>()
    const sectionHeights = new Map<string, number>()
    const [heightsVersion, setHeightsVersion] = createSignal(0)
    createEffect(
      on(
        [
          mode,
          layout,
          () => deps.prefs.wrap(),
          () => deps.prefs.ignoreWhitespace(),
          contextLines,
          showAllLines,
          () => props.directory,
        ],
        () => {
          // Mounted sections keep theirs: a section whose size doesn't change gets no new measurement.
          for (const path of [...sectionHeights.keys()]) if (!sections.has(path)) sectionHeights.delete(path)
          chunkMemory.clear()
          for (const path of [...minimapMarks.keys()]) if (!sections.has(path)) minimapMarks.delete(path)
          setHeightsVersion((v) => v + 1)
          setMinimapVer((v) => v + 1)
        },
        { defer: true },
      ),
    )
    const sectionObserver = new ResizeObserver((entries) => {
      let changed = false
      for (const entry of entries) {
        const element = entry.target as HTMLElement
        const path = element.dataset.path
        if (!path || !element.isConnected || unwrap(collapsedFiles)[path]) continue
        // A placeholder echoes the height the section was given, which says nothing new once it has been measured.
        if (sectionHeights.has(path) && element.querySelector(".wcp-placeholder")) continue
        const height = entry.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight
        // A section always has its header, so no height means the panel is hidden, not that the section shrank.
        if (height === 0 || sectionHeights.get(path) === height) continue
        sectionHeights.set(path, height)
        changed = true
      }
      if (changed) setHeightsVersion((v) => v + 1)
    })
    onCleanup(() => sectionObserver.disconnect())
    const bindSection = (path: string, element: HTMLElement) => {
      sections.set(path, element)
      sectionObserver.observe(element)
      onCleanup(() => {
        sectionObserver.unobserve(element)
        if (sections.get(path) === element) sections.delete(path)
      })
    }
    const [forcedFiles, setForcedFiles] = createStore<Record<string, boolean>>({})
    const [svgPreviews, setSvgPreviews] = createStore<Record<string, boolean>>({})
    const estimateHeight = (
      file: ChangedFile,
      index: number,
      state: { collapsed: boolean; forced: boolean; mode: DiffMode; context: number },
    ) => {
      const head = FILE_HEAD_HEIGHT + 1 + (index === 0 ? 0 : 1)
      if (state.collapsed) return head
      if (!state.forced && (minimizedOf(file, state.mode) || isLargeDiff(file, state.mode))) return head + GATE_HEIGHT
      if (state.mode !== "turn" && isRasterImagePath(file.path)) return head + IMAGE_BODY_HEIGHT
      const { added, deleted } = countsIn(file, state.mode)
      const changed = added + deleted
      if (changed === 0) return head + EMPTY_BODY_HEIGHT
      if (statusOf(file, state.mode) === "A") return head + changed * LINE_HEIGHT + BODY_PADDING
      const hunks = Math.min(50, Math.ceil(changed / 6))
      const rows = changed + 2 * state.context * hunks
      return head + rows * LINE_HEIGHT + (hunks - 1) * GAP_HEIGHT + BODY_PADDING
    }
    // Estimates only change with the files and settings; a section measuring itself only redoes the sums below.
    const sectionEstimates = createMemo(() => {
      void filesVersion()
      const files = listed()
      const currentMode = mode()
      const context = contextLines()
      // Only the collapsed and forced flags are tracked per file; the files' own fields come with filesVersion.
      const paths = listedPaths()
      const collapsed = new Uint8Array(files.length)
      const forced = new Uint8Array(files.length)
      for (let i = 0; i < files.length; i++) {
        collapsed[i] = collapsedFiles[paths[i]] ? 1 : 0
        forced[i] = forcedFiles[paths[i]] ? 1 : 0
      }
      return untrack(() => {
        const estimates = new Float64Array(files.length)
        // The minimap's mark for a file whose diff hasn't been on screen: a faint tick in its larger change's colour.
        const tints = new Uint8Array(files.length)
        for (let i = 0; i < files.length; i++) {
          const file = files[i]
          estimates[i] = estimateHeight(file, i, {
            collapsed: !!collapsed[i],
            forced: !!forced[i],
            mode: currentMode,
            context,
          })
          const { added, deleted } = countsIn(file, currentMode)
          if (file.binary || isRasterImagePath(file.path)) {
            // Line counts say nothing about a binary change (an LFS pointer always counts a couple), so go by status.
            const status = statusOf(file, currentMode)
            tints[i] = status === "A" ? MINIMAP_CODES.a : status === "D" ? MINIMAP_CODES.d : MINIMAP_CODES.b
          } else
            tints[i] = !added && !deleted ? 0 : added >= deleted ? MINIMAP_CODES.addedFile : MINIMAP_CODES.deletedFile
        }
        return { files, estimates, collapsed, tints }
      })
    })
    // Where each listed file's section starts; offsets[files.length] is where the last one ends.
    const sectionModel = createMemo(() => {
      void heightsVersion()
      const { files, estimates, collapsed } = sectionEstimates()
      const offsets = new Float64Array(files.length + 1)
      for (let i = 0; i < files.length; i++) {
        const measured = collapsed[i] ? undefined : sectionHeights.get(files[i].path)
        offsets[i + 1] = offsets[i] + (measured ?? estimates[i])
      }
      return { files, offsets }
    })
    const sectionWindow = createMemo(
      () => {
        const { files, offsets } = sectionModel()
        const vp = scrollViewport()
        const from = vp.top - SECTION_OVERSCAN_PX
        const to = vp.top + Math.max(vp.height, MIN_VIEWPORT_PX) + SECTION_OVERSCAN_PX
        const start = Math.min(files.length, sectionAt(offsets, from))
        const end = Math.min(files.length, sectionAt(offsets, to) + 1)
        return { start, end, top: offsets[start], bottom: offsets[files.length] - offsets[end] }
      },
      undefined,
      {
        equals: (a, b) => a.start === b.start && a.end === b.end && a.top === b.top && a.bottom === b.bottom,
      },
    )
    // Sections settling at their measured height and files being listed, leaving or collapsing all move the
    // sections, so the anchor is placed again; a view's files arriving after it's shown restore its spot. The
    // browser's own scroll anchoring is off for the diff column; it picks a row as its anchor, and loses it whenever
    // that row is re-rendered in the same frame.
    createEffect(() => {
      void sectionModel()
      void listReady()
      untrack(place)
    })
    const windowFiles = createMemo(() => {
      const { start, end } = sectionWindow()
      return sectionModel().files.slice(start, end)
    })
    // The body height a section's placeholder takes while the diff loads: what it last measured with the current
    // settings, else its estimate. A section mounting again then keeps its height instead of shrinking to the
    // estimate and growing back once its diff is shown, which would move everything below it twice.
    const bodyEstimate = (file: ChangedFile) =>
      (sectionHeights.get(file.path) ??
        untrack(() =>
          estimateHeight(file, 1, {
            collapsed: false,
            forced: !!forcedFiles[file.path],
            mode: mode(),
            context: contextLines(),
          }),
        )) -
      (FILE_HEAD_HEIGHT + 2)
    const sectionOffset = (path: string) => {
      const { files, offsets } = sectionModel()
      const index = files.findIndex((file) => file.path === path)
      return index === -1 ? undefined : offsets[index]
    }

    const minimapMarks = new Map<string, MinimapMark[]>()
    const [minimapVer, setMinimapVer] = createSignal(0)
    const [minimapCanvas, setMinimapCanvas] = createSignal<HTMLCanvasElement>()
    const updateMinimapMarks = (path: string, marks: MinimapMark[]) => {
      minimapMarks.set(path, marks)
      setMinimapVer((v) => v + 1)
    }
    const scrollFromMinimap = (clientY: number) => {
      const canvas = minimapCanvas()
      const root = scroller()
      if (!canvas || !root) return
      const rect = canvas.getBoundingClientRect()
      if (rect.height <= 0) return
      const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
      scrollForPerson(ratio * root.scrollHeight - root.clientHeight / 2)
    }
    const drawMinimap = (canvas: HTMLCanvasElement, root: HTMLElement) => {
      const { files, offsets } = sectionModel()
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const w = Math.round(rect.width * dpr)
      const h = Math.round(rect.height * dpr)
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      const g = canvas.getContext("2d")
      if (!g) return
      g.clearRect(0, 0, w, h)
      const totalH = Math.max(root.scrollHeight, 1)
      setScrollHeight(root.scrollHeight)
      const tickH = Math.max(2 * dpr, Math.round(2 * dpr))
      const padX = Math.round(2 * dpr)
      const barW = Math.max(2 * dpr, w - padX * 2)
      // Thousands of files share a few hundred pixel rows, so each row keeps only the last mark that lands on it and
      // the canvas is filled once per run of equal rows.
      const pixels = new Uint8Array(h)
      const paint = (offset: number, code: number) => {
        const y = Math.round((offset / totalH) * (h - tickH))
        pixels.fill(code, Math.max(0, y), Math.min(h, y + tickH))
      }
      const { tints } = sectionEstimates()
      const collapsed = unwrap(collapsedFiles)
      for (let i = 0; i < files.length; i++) {
        const secTop = offsets[i]
        const secH = offsets[i + 1] - secTop
        const marks = collapsed[files[i].path] ? undefined : minimapMarks.get(files[i].path)
        if (marks && marks.length > 0) {
          for (const mark of marks) paint(secTop + mark.ratio * secH, MINIMAP_CODES[mark.kind])
        } else if (tints[i]) paint(secTop, tints[i])
      }
      for (let y = 0; y < h;) {
        const code = pixels[y]
        let end = y + 1
        while (end < h && pixels[end] === code) end++
        if (code) {
          g.fillStyle = MINIMAP_COLORS[code]
          g.fillRect(padX, y, barW, end - y)
        }
        y = end
      }
    }
    // Marks redraw when the files, their heights or their changes do, at most every MINIMAP_REDRAW_MS since sections
    // settle continuously while scrolling; scrolling itself only moves the thumb, a separate element.
    let minimapTimer: ReturnType<typeof setTimeout> | undefined
    let minimapFrame = 0
    onCleanup(() => {
      clearTimeout(minimapTimer)
      cancelAnimationFrame(minimapFrame)
    })
    const scheduleMinimap = () => {
      if (minimapTimer !== undefined) return
      minimapTimer = setTimeout(() => {
        minimapFrame = requestAnimationFrame(() => {
          minimapTimer = undefined
          untrack(() => {
            const canvas = minimapCanvas()
            const root = scroller()
            if (canvas && root) drawMinimap(canvas, root)
          })
        })
      }, MINIMAP_REDRAW_MS)
    }
    createEffect(() => {
      const canvas = minimapCanvas()
      const root = scroller()
      void sectionModel()
      void minimapVer()
      void layout()
      if (!canvas || !root) return
      scheduleMinimap()
      const observer = new ResizeObserver(scheduleMinimap)
      observer.observe(canvas)
      onCleanup(() => observer.disconnect())
    })
    const minimapThumb = () => {
      const total = scrollHeight()
      const vp = scrollViewport()
      if (total <= vp.height || vp.height <= 0) return undefined
      return { top: `${(vp.top / total) * 100}%`, height: `${(vp.height / total) * 100}%` }
    }

    // Picking a file in the tree scrolls its diff into view, expanding it first when it was collapsed. Its header is
    // the anchor, so it stays at the top while the sections around it load and settle, until the person scrolls.
    const reveal = (path: string) => {
      setSelected(path)
      setCollapsedFiles(path, false)
      queueMicrotask(() => {
        const offset = untrack(() => sectionOffset(path))
        if (offset !== undefined) scrollToSpot({ path, offset: 0, top: offset })
      })
    }

    // A new base (a PR's target branch became known, or the folder switched branches) changes which commits count.
    // GitHub's own diff of a PR doesn't move with its base branch, so only a new head reloads it (below).
    createEffect(on([commitBase, prBaseSha], () => !remote() && void loadCommits(), { defer: true }))
    // A push to the PR shows its new commits in place; the files that didn't change keep their place and state.
    createEffect(
      on(
        () => preview()?.headSha,
        (head, before) => {
          if (!prKey || !head || head === before) return
          void loadCommits()
          const pr = untrack(preview)
          if (before && pr && untrack(visible))
            ctx.toast.show({ title: ctx.t("changes.prMoved", { number: pr.number }) })
        },
        { defer: true },
      ),
    )
    // A retargeted PR compares with another branch, so the tab starts over on it.
    createEffect(
      on(
        commitBase,
        (base, before) => {
          const pr = untrack(preview)
          if (!prKey || !pr || !base || !before || base === before || !untrack(visible)) return
          ctx.toast.show({ title: ctx.t("changes.prRetargeted", { number: pr.number, base }) })
        },
        { defer: true },
      ),
    )

    // PR line comments are offered only when "all commits" is exactly the PR's diff on GitHub: the local branch is at
    // the PR's head and was measured from GitHub's base. Comments are posted against that head commit.
    // When a PR exists but the checkout doesn't match it, the button stays visible but disabled with the reason, so
    // it doesn't vanish without explanation (for example after the author pushes).
    const prCommentState = createMemo(() => {
      const pr = pullRequest()
      // GitHub's own patches are its PR diff, at the commit they were read at.
      if (remote()) {
        const head = remoteFiles.headSha
        if (!pr || !head) return undefined
        const stale = !!pr.headSha && pr.headSha !== head
        const reason = stale ? ctx.t("changes.prCommentPreviewStale", { number: pr.number }) : undefined
        return { repo: pr.repo, number: pr.number, commitId: head, reason }
      }
      const list = commits()
      if (commitView() !== "all" || !pr?.headSha || !pr.baseSha || !list?.head) return undefined
      const previewing = !!preview()
      const reason =
        list.head !== pr.headSha
          ? ctx.t(previewing ? "changes.prCommentPreviewStale" : "changes.prCommentBehind", { number: pr.number })
          : list.baseSha !== pr.baseSha
            ? ctx.t(previewing ? "changes.prCommentPreviewBase" : "changes.prCommentBase")
            : deps.prefs.ignoreWhitespace()
              ? ctx.t("changes.prCommentWhitespace")
              : undefined
      return { repo: pr.repo, number: pr.number, commitId: pr.headSha, reason }
    })
    const prCommentTarget = () => {
      const state = prCommentState()
      return state && !state.reason ? state : undefined
    }

    // Files marked viewed on the PR, in the same view Comment on PR uses. GitHub un-marks a file itself when a later
    // push changes it (DISMISSED), so this only reads and writes the state. It's re-read when the PR's head commit
    // changes, when the panel comes on screen (at most every VIEWED_STALE_MS) and on Refresh; there's no polling.
    const [viewed, setViewed] = createSignal<Record<string, ViewedState>>({})
    const viewedTarget = () => {
      const state = prCommentState()
      const id = pullRequest()?.id
      return state && id ? { ...state, prId: id, key: `${state.repo}#${state.number}@${state.commitId}` } : undefined
    }
    // Rapid toggles of one file go out one request at a time, always for the latest choice, so GitHub ends on what
    // the checkbox shows; `confirmed` is what GitHub last reported or accepted.
    const confirmed = new Map<string, ViewedState | undefined>()
    const wanted = new Map<string, boolean>()
    let viewedFor: string | undefined
    let viewedLoadedAt = 0
    const showViewed = (files: Record<string, ViewedState>) => {
      setViewed(files)
      const key = untrack(viewedTarget)?.key
      if (key && key === viewedFor) putLru(viewedMemory, key, { files, at: viewedLoadedAt }, DIR_CACHE_MAX)
    }
    const loadViewed = async (force = false) => {
      const target = viewedTarget()
      const rpc = deps.rpc()
      if (!target || !rpc) return
      if (!force && target.key === viewedFor && Date.now() - viewedLoadedAt < VIEWED_STALE_MS) return
      // Off screen, the marks remembered for the PR stay up and GitHub is asked once the panel shows.
      if (!force && !untrack(visible)) return
      const result = await viewedReads
        .run(
          target.key,
          () => {
            const writes = viewedWriteCount
            return read("interactive", "githubViewedFiles", () =>
              rpc.githubViewedFiles({ repo: target.repo, number: target.number }),
            ).then((answer) => ({ ...(answer as Omit<ViewedRead, "writes">), writes }))
          },
          { fresh: force },
        )
        .catch(() => undefined)
      if (!result?.ok || viewedTarget()?.key !== target.key) return
      const seedKey = `${untrack(spotKey)}\n${target.key}`
      const first = !viewedSeeded.has(seedKey)
      viewedSeeded.add(seedKey)
      viewedFor = target.key
      viewedLoadedAt = Date.now()
      // A file with toggles still on their way keeps the state you chose rather than what GitHub had a moment ago.
      const current = viewed()
      const merged = { ...result.files }
      for (const [path, write] of viewedWrites.get(target.key) ?? [])
        if (write.at > result.writes) merged[path] = write.state
      for (const path of wanted.keys()) if (current[path]) merged[path] = current[path]
      showViewed(merged)
      // As on GitHub, viewed files start collapsed; after that, collapsing follows only your own toggles.
      if (first) {
        batch(() => {
          for (const [path, state] of Object.entries(result.files))
            if (state === "VIEWED") setCollapsedFiles(path, true)
        })
      }
    }
    createEffect(
      on(
        () => viewedTarget()?.key,
        (key) => {
          const known = key ? viewedMemory.get(key) : undefined
          if (known) {
            setViewed(known.files)
            viewedFor = key
            viewedLoadedAt = known.at
          }
          if (key) return void loadViewed()
          viewedFor = undefined
          setViewed({})
        },
      ),
    )
    createEffect(on(visible, (shown) => shown && void loadViewed()))
    const viewedState = (path: string) => (viewedTarget() ? viewed()[path] : undefined)
    const viewedDisabledReason = () => viewedTarget()?.reason
    const toggleViewed = async (path: string) => {
      const target = viewedTarget()
      const rpc = deps.rpc()
      if (!target || target.reason || !rpc) return
      const before = viewed()[path]
      const next = before !== "VIEWED"
      showViewed({ ...viewed(), [path]: next ? "VIEWED" : "UNVIEWED" })
      if (next) moveOnFrom(path)
      setCollapsedFiles(path, next)
      const syncing = wanted.has(path)
      wanted.set(path, next)
      if (syncing) return
      // While nothing is in flight for this file, what it showed is what GitHub has.
      confirmed.set(path, before)
      let sending = next
      try {
        while ((confirmed.get(path) === "VIEWED") !== (sending = wanted.get(path)!)) {
          const result = (await rpc.githubSetViewed({ prId: target.prId, path, viewed: sending })) as GitResult
          if (!result.ok) throw new Error(result.output)
          const state = sending ? "VIEWED" : "UNVIEWED"
          confirmed.set(path, state)
          const writes = viewedWrites.get(target.key) ?? new Map<string, { state: ViewedState; at: number }>()
          writes.set(path, { state, at: ++viewedWriteCount })
          putLru(viewedWrites, target.key, writes, DIR_CACHE_MAX)
        }
      } catch (cause) {
        const state = confirmed.get(path)
        showViewed({ ...viewed(), [path]: state ?? "UNVIEWED" })
        setCollapsedFiles(path, state === "VIEWED")
        ctx.toast.show({
          variant: "error",
          title: ctx.t(sending ? "changes.viewedFailed" : "changes.unviewedFailed"),
          description: cause instanceof Error ? cause.message : String(cause),
        })
      } finally {
        wanted.delete(path)
      }
    }
    // Counts the listed files of this view that GitHub lists for the PR.
    const viewedCount = createMemo(() => {
      if (!viewedTarget()) return undefined
      const map = viewed()
      const known = listedPaths().filter((path) => map[path] !== undefined)
      if (known.length === 0) return undefined
      return { viewed: known.filter((path) => map[path] === "VIEWED").length, total: known.length }
    })

    // The list stays hidden until git answers, so it never shows files the clicked count doesn't. The requested mode
    // comes from the sidebar's last check, which may be behind, so the fresh listing has the last word unless the user
    // picked a view meanwhile. A refresh already running is new enough to answer it.
    createEffect(() => {
      const req = deps.workingTarget?.()
      if (prKey || !req || req.sessionID !== props.sessionID || req.seq === lastWorkingSeq) return
      lastWorkingSeq = req.seq
      untrack(() => {
        batch(() => {
          setCommitView(undefined)
          setTurnView(false)
          setWorkMode(req.mode)
          setQuery("")
          resetFilters()
          setChanges({ loaded: false, branch: undefined, files: [], total: 0 })
          bumpFiles()
        })
        void (running ?? load()).then(() => {
          if (lastWorkingSeq !== req.seq || commitView() || turnView() || workMode() !== req.mode) return
          const listed = changes.files
          if (listed.length === 0) return
          setWorkMode(workingMode(listed.length, listed.filter((file) => file.unstaged).length))
        })
      })
    })

    createEffect(() => {
      const req = deps.revealTarget?.()
      if (!req || req.sessionID !== props.sessionID || req.seq === lastRevealSeq || !visible()) return
      if (req.pr?.toLowerCase() !== prKey?.toLowerCase()) return
      const show = () => {
        lastRevealSeq = req.seq
        setQuery("")
        resetFilters()
        reveal(req.path)
      }
      if (remote()) {
        if (remoteFiles.loaded && remoteFiles.files.some((item) => item.path === req.path)) show()
        return
      }
      if (prKey) {
        // A single commit may not touch the file, so the PR's whole diff is shown instead.
        if (!rangeLoaded()) return
        if (rangeFiles.files.some((item) => item.path === req.path)) show()
        else if (commitView() !== "all") setCommitView("all")
        return
      }
      const working = changes.files.find((item) => item.path === req.path)
      if (working) {
        if (commitView()) setCommitView(undefined)
        setTurnView(false)
        if (!inMode(working, workMode())) setWorkMode("all")
        lastRevealSeq = req.seq
        setQuery("")
        resetFilters()
        reveal(req.path)
        return
      }
      if (!commitView() && (commits()?.commits.length ?? 0) > 0) {
        setCommitView("all")
        return
      }
      // The list still shown may be the previous view's, so wait for this range's files.
      if (rangeLoaded() && rangeFiles.files.some((item) => item.path === req.path)) {
        lastRevealSeq = req.seq
        setQuery("")
        resetFilters()
        reveal(req.path)
      }
    })

    // Git writes go one at a time, and the panel stays busy until the refreshed status is in, so nothing acts on rows
    // the last write made stale.
    const mutating = () => busy() || !!committing()
    type FailureIntent = Pick<FailureReport, "action" | "source" | "command" | "details">
    const run = async (action: () => Promise<GitResult> | undefined, intent: FailureIntent) => {
      if (mutating()) return
      setBusy(true)
      const started = failureStart()
      const failed = (output: string) =>
        ctx.toast.show({
          variant: "error",
          title: ctx.t("changes.failed"),
          description: output,
          actions: fixActions({ ...started, ...intent, output }),
        })
      try {
        const result = await action()
        if (result && !result.ok) failed(result.output)
      } catch (cause) {
        failed(String(cause))
      } finally {
        await load()
        setBusy(false)
      }
    }

    const toggle = (group: readonly ChangedFile[]) => {
      const rpc = deps.rpc()
      if (!rpc || group.length === 0 || readOnly() || mutating()) return
      const paths = group.map((file) => file.path)
      dropDiffCache(props.directory, paths)
      const unstage = stageStateOf(group) === "all"
      const verb = unstage ? "unstage" : "stage"
      void run(
        () =>
          unstage
            ? (rpc.gitUnstage({ directory: props.directory, paths }) as Promise<GitResult>)
            : (rpc.gitStage({ directory: props.directory, paths }) as Promise<GitResult>),
        {
          action: paths.length === 1 ? `${verb} ${paths[0]}` : `${verb} the ${paths.length} files listed below`,
          source: `${PANEL_SOURCE}: ${unstage ? "Unstage" : "Stage"}`,
          command: unstage
            ? "git restore --staged -- <files> (git rm --cached before the first commit)"
            : "git add -A -- <files>",
          details: [{ label: "Files, as the panel showed them", text: fileList(group) }],
        },
      )
    }

    // Discarding only touches unstaged changes, so it's offered in the views that show them.
    const canRevert = (group: readonly ChangedFile[]) =>
      !readOnly() && workMode() !== "staged" && group.some((file) => file.unstaged)

    const revert = async (group: readonly ChangedFile[]) => {
      const rpc = deps.rpc()
      const targets = group.filter((file) => file.unstaged)
      if (!rpc || targets.length === 0 || mutating()) return
      const untracked = targets.filter((file) => file.unstaged === "?").map((file) => file.path)
      const tracked = targets.filter((file) => file.unstaged !== "?").map((file) => file.path)
      const ok = await ctx.dialogs.confirm({
        title:
          targets.length === 1
            ? ctx.t("changes.revertOne", { file: basename(targets[0].path) })
            : ctx.t("changes.revertMany", { count: targets.length }),
        description: ctx.t(untracked.length ? "changes.revertUntracked" : "changes.revertDescription"),
        confirm: ctx.t("changes.revert"),
        danger: true,
      })
      if (!ok || mutating()) return
      dropDiffCache(props.directory, [...tracked, ...untracked])
      void run(() => rpc.gitRevert({ directory: props.directory, tracked, untracked }) as Promise<GitResult>, {
        action:
          targets.length === 1
            ? `discard the unstaged changes to ${targets[0].path}${untracked.length ? ", deleting it since it's untracked" : ""}`
            : `discard the unstaged changes to the ${targets.length} files listed below${untracked.length ? ", deleting the untracked ones" : ""}`,
        source: `${PANEL_SOURCE}: Discard`,
        command: [
          tracked.length ? "git restore --worktree -- <tracked files>" : "",
          untracked.length ? "git clean -f -q -- <untracked files>" : "",
        ]
          .filter(Boolean)
          .join(", then "),
        details: [
          { label: "Confirmed by me", text: "yes, in the discard dialog; staged changes were to stay as they are" },
          { label: "Files, as the panel showed them", text: fileList(targets) },
        ],
      })
    }

    // Dragging the file list's left edge resizes it; the diff column always keeps at least MIN_DIFF_WIDTH.
    const startResize = (event: PointerEvent) => {
      const handle = event.currentTarget as HTMLElement
      const aside = handle.parentElement
      const body = aside?.parentElement
      if (!aside || !body) return
      event.preventDefault()
      handle.setPointerCapture(event.pointerId)
      const startX = event.clientX
      const startWidth = aside.getBoundingClientRect().width
      const max = Math.max(MIN_TREE_WIDTH, body.getBoundingClientRect().width - MIN_DIFF_WIDTH)
      const move = (next: PointerEvent) =>
        deps.fileList.setWidth(Math.round(Math.min(max, Math.max(MIN_TREE_WIDTH, startWidth + startX - next.clientX))))
      const stop = () => {
        handle.removeEventListener("pointermove", move)
        handle.removeEventListener("pointerup", stop)
        handle.removeEventListener("pointercancel", stop)
      }
      handle.addEventListener("pointermove", move)
      handle.addEventListener("pointerup", stop)
      handle.addEventListener("pointercancel", stop)
    }

    const [menuOpen, setMenuOpen] = createSignal(false)
    // Opening the menu loads the agent turn's totals so its row shows them before it is picked.
    createEffect(() => {
      if (menuOpen() && !turnView()) void untrack(loadTurn)
    })
    const [commitsOpen, setCommitsOpen] = createSignal(false)
    const [moreOpen, setMoreOpen] = createSignal(false)
    const [explainMenu, setExplainMenu] = createSignal<string>()
    const [fileAsk, setFileAsk] = createSignal<string>()
    const [fileAskText, setFileAskText] = createSignal("")
    createEffect(() => {
      if (!fileAsk()) setFileAskText("")
    })
    const [filesOpen, setFilesOpen] = createSignal(false)
    const [filesQuery, setFilesQuery] = createSignal("")
    const [hideViewed, setHideViewed] = createSignal(false)

    // How much of the toolbar folds away, chosen from measured widths rather than fixed breakpoints: 1 moves the
    // context controls into More, 2 also the view buttons, 3 also shortens the change-view picker to its counts, and
    // 4 also reduces the branch button to its icon.
    // Widths of hidden groups are remembered from when they last showed.
    const [fold, setFold] = createSignal(0)
    const BAR_GAP = 6
    const barWidths = {
      mode: 0,
      modeCompact: 0,
      branch: 0,
      branchFixed: 0,
      branchTail: 0,
      branchCompact: 0,
      context: 0,
      view: 0,
    }
    let barEl: HTMLDivElement | undefined
    let modeEl: HTMLDivElement | undefined
    let branchEl: HTMLSpanElement | undefined
    let contextEl: HTMLSpanElement | undefined
    // The view buttons fold together but sit apart: Split and Collapse all, then Expand and Open in after a separator.
    let viewEl: HTMLSpanElement | undefined
    let expandEl: HTMLSpanElement | undefined
    const measureBar = () => {
      if (!barEl || !barEl.isConnected) return
      const level = fold()
      if (modeEl?.isConnected) {
        if (level < 3) barWidths.mode = modeEl.offsetWidth
        else barWidths.modeCompact = modeEl.offsetWidth
      }
      if (contextEl?.isConnected && level < 1) barWidths.context = contextEl.offsetWidth
      if (viewEl?.isConnected && expandEl?.isConnected && level < 2)
        barWidths.view = viewEl.offsetWidth + expandEl.offsetWidth
      if (!branchEl?.isConnected) {
        barWidths.branch = 0
        barWidths.branchFixed = 0
        barWidths.branchTail = 0
        barWidths.branchCompact = 0
      } else if (level < 4) {
        const start = branchEl.querySelector<HTMLElement>(".wcp-branch-start")
        const end = branchEl.querySelector<HTMLElement>(".wcp-branch-end")
        const endHidden = end ? end.scrollWidth - end.clientWidth : 0
        barWidths.branch = branchEl.offsetWidth + (start ? start.scrollWidth - start.clientWidth : 0) + endHidden
        // The narrowest the button gets with the whole end of the name showing: the start cut to its ellipsis.
        barWidths.branchTail = start
          ? barWidths.branch - start.scrollWidth + Math.min(start.scrollWidth, BRANCH_ELLIPSIS_WIDTH)
          : barWidths.branch
        // A PR's number never shrinks, so the branch floor grows by its width.
        const chip = branchEl.querySelector<HTMLElement>(".wcp-branch")
        const chipItem = Array.from(branchEl.children).find((child) => chip && child.contains(chip))
        const number = branchEl.querySelector<HTMLElement>(".wcp-preview-number")
        const numberGap = chip ? parseFloat(getComputedStyle(chip).columnGap) || 0 : 0
        barWidths.branchFixed =
          (chipItem instanceof HTMLElement ? branchEl.offsetWidth - chipItem.offsetWidth : 0) +
          (number ? number.offsetWidth + numberGap : 0)
      } else barWidths.branchCompact = branchEl.offsetWidth
      const style = getComputedStyle(barEl)
      let fixed = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      let items = 0
      for (const child of barEl.children) {
        if (!(child instanceof HTMLElement) || child.offsetParent === null) continue
        items++
        if (child === modeEl || child === branchEl || child === contextEl || child === viewEl || child === expandEl)
          continue
        if (child.classList.contains("wcp-spacer")) continue
        fixed += child.offsetWidth
      }
      const groups = (next: number) => (next < 1 ? 1 : 0) + (next < 2 ? 2 : 0)
      const shown = items - groups(level)
      const need = (next: number) =>
        fixed +
        BAR_GAP * (shown + groups(next) - 1) +
        (next < 3 ? barWidths.mode : barWidths.modeCompact || barWidths.mode) +
        (next < 4
          ? Math.min(barWidths.branch, Math.max(BRANCH_MIN_WIDTH + barWidths.branchFixed, barWidths.branchTail))
          : barWidths.branchCompact) +
        (next < 1 ? barWidths.context : 0) +
        (next < 2 ? barWidths.view : 0)
      const width = barEl.clientWidth
      let next = 0
      while (next < 4 && need(next) > width) next++
      if (next !== level) setFold(next)
    }
    let barFrame = 0
    const scheduleBarMeasure = () => {
      cancelAnimationFrame(barFrame)
      barFrame = requestAnimationFrame(measureBar)
    }
    const bindBar = (element: HTMLDivElement) => {
      barEl = element
      const resize = new ResizeObserver(scheduleBarMeasure)
      resize.observe(element)
      const mutations = new MutationObserver(scheduleBarMeasure)
      mutations.observe(element, { childList: true, subtree: true, characterData: true })
      onCleanup(() => {
        cancelAnimationFrame(barFrame)
        resize.disconnect()
        mutations.disconnect()
      })
    }
    createEffect(() => {
      if (!menuOpen()) setCommitsOpen(false)
      else void loadCommits()
    })
    const closeMenu = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) {
        setMenuOpen(false)
        setFilterOpen(false)
        setMoreOpen(false)
        setFilesOpen(false)
        setExplainMenu(undefined)
        return
      }
      if (!event.target.closest(".wcp-mode")) setMenuOpen(false)
      if (!event.target.closest(".wcp-explain-wrap")) setExplainMenu(undefined)
      if (!event.target.closest(".wcp-filter")) setFilterOpen(false)
      if (!event.target.closest(".wcp-more")) setMoreOpen(false)
      if (!event.target.closest(".wcp-files-menu-slot")) setFilesOpen(false)
    }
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
      const copyLines =
        picked.length === 2 && picked[0].kind === "del" && picked[1].kind === "add" ? [picked[1]] : picked
      const text = copyLines.map((line) => line.text).join("\n")
      clipboard?.setData("text/plain", text)
      void ctx.system
        .copy(text)
        .then(() => ctx.toast.show({ title: ctx.t("changes.copiedRange", { range: label }) }))
        .catch(() => {})
      return true
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (event.target instanceof Element && event.target.closest("[data-owns-escape]")) return
        setMenuOpen(false)
        setFilterOpen(false)
        setMoreOpen(false)
        setFilesOpen(false)
        if (explainMenu()) {
          setExplainMenu(undefined)
          return
        }
        if (fileAsk()) {
          setFileAsk(undefined)
          return
        }
        if (commentOpen()) {
          setCommentOpen(false)
          return
        }
        setLineSelection(undefined)
        return
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "c") return
      if (!copySelectedLines()) return
      event.preventDefault()
      event.stopPropagation()
    }
    const onCopy = (event: ClipboardEvent) => {
      if (!copySelectedLines(event.clipboardData)) return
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

    const Label = (labelProps: { icon: IconName; name: string; added: number; deleted: number }) => (
      <>
        <ui.Icon name={labelProps.icon} size="small" class="wcp-mode-icon" />
        <span class="wcp-mode-name">{labelProps.name}</span>
        <Show when={labelProps.added}>
          <span class="wcp-added">+{labelProps.added}</span>
        </Show>
        <Show when={labelProps.deleted}>
          <span class="wcp-deleted">−{labelProps.deleted}</span>
        </Show>
      </>
    )
    const ModeLabel = (labelProps: { value: WorkMode }) => (
      <Label
        icon={MODE_ICONS[labelProps.value]}
        name={ctx.t(`changes.mode.${labelProps.value}`)}
        added={totals(labelProps.value).added}
        deleted={totals(labelProps.value).deleted}
      />
    )
    const commitOf = (sha: string) => commits()?.commits.find((entry) => entry.sha === sha)
    const viewedCommit = () => {
      const view = commitView()
      return view && view !== "all" ? commitOf(view) : undefined
    }
    const turnTotals = createMemo(() => {
      void filesVersion()
      return untrack(() =>
        turnFiles.files.reduce(
          (sum, file) => ({ added: sum.added + file.stagedAdded, deleted: sum.deleted + file.stagedDeleted }),
          { added: 0, deleted: 0 },
        ),
      )
    })
    const TurnLabel = () => (
      <Label icon="brain" name={ctx.t("changes.mode.turn")} added={turnTotals().added} deleted={turnTotals().deleted} />
    )
    const CurrentLabel = () => (
      <Show when={!turnView()} fallback={<TurnLabel />}>
        <CurrentGitLabel />
      </Show>
    )
    const remoteTotals = createMemo(() => {
      void filesVersion()
      return untrack(() =>
        remoteFiles.files.reduce(
          (sum, file) => ({ added: sum.added + file.stagedAdded, deleted: sum.deleted + file.stagedDeleted }),
          { added: 0, deleted: 0 },
        ),
      )
    })
    const allTotals = () =>
      remote() ? remoteTotals() : { added: commits()?.added ?? 0, deleted: commits()?.deleted ?? 0 }
    const CurrentGitLabel = () => (
      <Show when={commitView()} fallback={<ModeLabel value={workMode()} />}>
        <Label
          icon={deps.icons.commit}
          name={viewedCommit()?.subject ?? ctx.t("changes.allCommits")}
          added={viewedCommit()?.added ?? allTotals().added}
          deleted={viewedCommit()?.deleted ?? allTotals().deleted}
        />
      </Show>
    )
    // Branch names share prefixes and differ at the end, so the start shrinks and the tail always shows.
    const BranchName = (nameProps: { name: string }) => {
      const tail = () => nameProps.name.slice(-Math.min(BRANCH_TAIL, Math.floor(nameProps.name.length / 2)))
      const head = () => nameProps.name.slice(0, nameProps.name.length - tail().length)
      return (
        <span class="wcp-branch-name" title={nameProps.name}>
          <span class="wcp-branch-start">{head()}</span>
          <span class="wcp-branch-end">{tail()}</span>
        </span>
      )
    }
    // How long ago a commit was made, such as "now", "5m", "3h" or "2d", like session times in the sidebar.
    const commitAge = (time: number) => {
      const minutes = Math.round((Date.now() - time) / 60_000)
      if (minutes < 1) return ctx.t("changes.commitNow")
      if (minutes < 60) return `${minutes}m`
      const hours = Math.round(minutes / 60)
      if (hours < 24) return `${hours}h`
      const days = Math.round(hours / 24)
      if (days < 30) return `${days}d`
      const months = Math.round(days / 30)
      return months < 12 ? `${months}mo` : `${Math.round(months / 12)}y`
    }
    const currentName = () =>
      turnView()
        ? ctx.t("changes.mode.turn")
        : commitView()
          ? (viewedCommit()?.subject ?? ctx.t("changes.allCommits"))
          : ctx.t(`changes.mode.${workMode()}`)
    const ModeButton = () => (
      <button
        type="button"
        class="wcp-mode-button"
        aria-label={ctx.t("changes.modeLabel")}
        aria-expanded={menuOpen()}
        data-compact={fold() >= 3 ? "" : undefined}
        onClick={() => setMenuOpen(!menuOpen())}
      >
        <CurrentLabel />
        <ui.Icon name="chevron-down" size="small" class="wcp-chevron" />
      </button>
    )
    const pickCommit = (view: CommitView) => {
      setCommitView(view)
      setMenuOpen(false)
    }
    const AllCommitsOption = () => (
      <button
        type="button"
        role="menuitemradio"
        aria-checked={commitView() === "all"}
        class="wcp-mode-option"
        onClick={() => pickCommit("all")}
      >
        <span class="wcp-mode-name wcp-mode-strong">{ctx.t("changes.allCommits")}</span>
        <span class="wcp-added">+{allTotals().added}</span>
        <span class="wcp-deleted">−{allTotals().deleted}</span>
        <span class="wcp-spacer" />
        <Show when={commitView() === "all"}>
          <ui.Icon name="check-small" size="small" />
        </Show>
      </button>
    )
    const CommitOptions = () => (
      <Show
        when={!remote()}
        fallback={
          <>
            <div class="wcp-menu-note">{ctx.t("changes.remoteCommits")}</div>
            <AllCommitsOption />
          </>
        }
      >
        <Show
          when={(commits()?.commits.length ?? 0) > 0}
          fallback={
            <div class="wcp-menu-note">
              {commits()?.base ? ctx.t("changes.noCommits", { base: commits()?.base ?? "" }) : ctx.t("changes.noBase")}
            </div>
          }
        >
          <Show when={commits()?.base}>
            {(base) => <div class="wcp-menu-note">{ctx.t("changes.comparedWith", { base: base() })}</div>}
          </Show>
          <AllCommitsOption />
          <div class="wcp-more-sep" role="separator" />
          <For each={commits()?.commits ?? []}>
            {(entry) => (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={commitView() === entry.sha}
                class="wcp-mode-option"
                title={`${entry.sha.slice(0, 10)} ${entry.subject}${
                  entry.time ? `\n${new Date(entry.time).toLocaleString()}` : ""
                }`}
                onClick={() => pickCommit(entry.sha)}
              >
                <span class="wcp-commit-sha">{entry.sha.slice(0, 7)}</span>
                <span class="wcp-mode-name wcp-subject">{entry.subject}</span>
                <Show when={entry.added}>
                  <span class="wcp-added">+{entry.added}</span>
                </Show>
                <Show when={entry.deleted}>
                  <span class="wcp-deleted">−{entry.deleted}</span>
                </Show>
                <span class="wcp-spacer" />
                <Show when={entry.time}>{(time) => <span class="wcp-commit-age">{commitAge(time())}</span>}</Show>
                <Show when={commitView() === entry.sha}>
                  <ui.Icon name="check-small" size="small" />
                </Show>
              </button>
            )}
          </For>
        </Show>
      </Show>
    )

    const [copiedPath, setCopiedPath] = createSignal<string>()
    let copyTimer: ReturnType<typeof setTimeout> | undefined
    onCleanup(() => clearTimeout(copyTimer))
    const copyPath = async (path: string) => {
      try {
        await ctx.system.copy(path)
        setCopiedPath(path)
        clearTimeout(copyTimer)
        copyTimer = setTimeout(() => setCopiedPath((current) => (current === path ? undefined : current)), 1500)
      } catch {
        // Ignore clipboard errors if the window lost focus.
      }
    }

    const copyFileList = async () => {
      const paths = listed().map((file) => file.path)
      if (paths.length === 0) return
      try {
        await ctx.system.copy(paths.join("\n"))
        ctx.toast.show({ title: ctx.plural("changes.copiedFiles", paths.length) })
      } catch {
        // Ignore clipboard errors if the window lost focus.
      }
    }
    const refreshAll = () => {
      if (props.pr) {
        // New PR details re-read its commits or files on their own when the PR moved on.
        deps.prDetails?.refresh(props.pr)
        void loadCommits({ fresh: true })
        void loadViewed(true)
        return
      }
      void load()
      void loadCommits({ fresh: true })
      void loadViewed(true)
      deps.changed(props.directory)
    }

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
    const sendSelection = (file: ChangedFile, comment: string, send: boolean, wholeFile = false) => {
      const target = composer()
      if (!target) return
      deps.exitFullWidth?.(props.sessionID)
      const sel = wholeFile ? undefined : selectionFor(file.path)
      const commentID = `${ctx.id}:comment-${Date.now()}`
      if (sel) {
        const quoted = quoteSelection(file, sel)
        target.attach({
          type: "quote",
          commentID,
          text: quoted.text,
          comment,
          source: quoted.source,
        })
        setLineSelection(undefined)
        setCommentOpen(false)
        if (send) target.send(commentID)
        else {
          target.focus()
          ctx.toast.show({ title: ctx.t("changes.attached", { target: quoted.source.label }) })
        }
      } else {
        target.attach({
          type: "quote",
          commentID,
          text: explainScope(file),
          comment,
          source: { label: basename(file.path), icon: "file-document", subject: file.path },
        })
        if (send) target.send(commentID)
        else {
          target.focus()
          ctx.toast.show({ title: ctx.t("changes.attached", { target: basename(file.path) }) })
        }
      }
    }
    const postPrComment = async (file: ChangedFile, text: string, position: PrCommentPosition) => {
      const rpc = deps.rpc()
      const target = prCommentTarget()
      if (!rpc || !target) return false
      const started = failureStart()
      const pr = pullRequest()
      const failed = (output: string) =>
        ctx.toast.show({
          variant: "error",
          title: ctx.t("changes.prPostFailed"),
          description: output,
          actions: fixActions({
            ...started,
            action: `post the review comment below on ${file.path} in pull request ${target.repo}#${target.number}, at the lines given`,
            source: `${PANEL_SOURCE}: Comment on PR`,
            pr: {
              repo: target.repo,
              number: target.number,
              title: pr?.title,
              url: pr?.url,
              branch: pr?.branch,
              base: pr?.base,
              headSha: target.commitId,
            },
            command: `gh api repos/${target.repo}/pulls/${target.number}/comments -f body=<comment> -f commit_id=${target.commitId} -f path=${file.path} -F line=${position.line} -f side=${position.side}${position.startLine !== undefined && position.startLine !== position.line ? ` -F start_line=${position.startLine} -f start_side=${position.startSide ?? position.side}` : ""}`,
            details: [{ label: "Comment text", text }],
            output,
          }),
        })
      try {
        const result = (await rpc.githubCommentLines({
          ...target,
          path: file.path,
          ...position,
          body: text,
        })) as GitResult & { url?: string }
        if (!result.ok) {
          failed(result.output)
          return false
        }
        ctx.toast.show({
          variant: "success",
          title: ctx.t("changes.prPosted", { number: target.number }),
          ...(result.url ? { description: result.url } : {}),
        })
        setLineSelection(undefined)
        setCommentOpen(false)
        return true
      } catch (cause) {
        failed(String(cause))
        return false
      }
    }
    const explain = (file: ChangedFile) => sendSelection(file, deps.prompt("changes.explainPrompt"), true)
    const explainFile = (file: ChangedFile) => sendSelection(file, deps.prompt("changes.explainPrompt"), true, true)
    const askAboutFile = (file: ChangedFile) => {
      const question = fileAskText().trim()
      if (!question) return
      setFileAsk(undefined)
      sendSelection(file, question, true, true)
    }

    const applyPartialPatch = async (
      file: ChangedFile,
      patch: string,
      target: "stage" | "unstage" | "discard",
      toastTitle?: string,
      undoTarget?: "stage" | "unstage",
    ) => {
      const rpc = deps.rpc()
      if (!rpc || mutating()) return
      if (target === "discard") {
        const ok = await ctx.dialogs.confirm({
          title: toastTitle ?? ctx.t("changes.discardHunkTitle", { file: basename(file.path) }),
          description: ctx.t("changes.revertDescription"),
          confirm: ctx.t("changes.revert"),
          danger: true,
        })
        if (!ok || mutating()) return
      }
      setBusy(true)
      let ok = false
      const started = failureStart()
      const failed = (output: string) =>
        ctx.toast.show({
          variant: "error",
          title: ctx.t("changes.failed"),
          description: output,
          actions: fixActions({
            ...started,
            action:
              target === "discard"
                ? `discard the selected changes in ${file.path}, as the patch below shows them`
                : `${target} only the selected changes in ${file.path}, as the patch below shows them`,
            source: `${PANEL_SOURCE}: ${target === "stage" ? "Stage" : target === "unstage" ? "Unstage" : "Discard"} selected lines or hunk`,
            command:
              target === "stage"
                ? "git apply --cached --recount --whitespace=nowarn - (patch on stdin)"
                : target === "unstage"
                  ? "git apply --cached -R --recount --whitespace=nowarn - (patch on stdin)"
                  : "git apply -R --recount --whitespace=nowarn - (patch on stdin)",
            details: [
              ...(target === "discard"
                ? [{ label: "Confirmed by me", text: "yes, in the discard dialog; the rest of the file was to stay" }]
                : []),
              { label: "File, as the panel showed it", text: fileList([file]) },
              { label: "Patch", text: patch },
            ],
            output,
          }),
        })
      try {
        dropDiffCache(props.directory, [file.path])
        const result = (await rpc.gitApplyPatch({ directory: props.directory, patch, target })) as GitResult
        ok = result.ok
        if (!result.ok) failed(result.output)
      } catch (cause) {
        failed(String(cause))
      } finally {
        // The diff on screen refetches after this, so its selection would name lines the patch already moved.
        if (ok) clearLineSelection(file.path)
        await load()
        setBusy(false)
      }
      if (ok && target !== "discard" && toastTitle) {
        ctx.toast.show({
          title: toastTitle,
          ...(undoTarget
            ? {
                action: {
                  label: ctx.t("changes.undo"),
                  onClick: () => void applyPartialPatch(file, patch, undoTarget),
                },
              }
            : {}),
        })
      }
    }

    const Guides = (guideProps: { depth: number }) => (
      <For each={Array.from({ length: guideProps.depth }, (_, level) => level)}>
        {(level) => <span class="wcp-guide" style={{ left: `${15 + level * 12}px` }} aria-hidden="true" />}
      </For>
    )

    // The viewed checkbox for list rows: only for files GitHub lists for the PR, with a dot when a push un-marked it.
    const ViewedBox = (boxProps: { path: string }) => (
      <Show when={viewedState(boxProps.path)}>
        {(state) => (
          <>
            <Checkbox
              state={state() === "VIEWED" ? "all" : "none"}
              label={ctx.t("changes.viewed")}
              title={
                viewedDisabledReason() ?? ctx.t(state() === "VIEWED" ? "changes.unmarkViewed" : "changes.markViewed")
              }
              disabled={!!viewedDisabledReason()}
              onToggle={() => void toggleViewed(boxProps.path)}
            />
            <Show when={state() === "DISMISSED"}>
              <span class="wcp-viewed-dot" title={ctx.t("changes.viewedChangedHint")} />
            </Show>
          </>
        )}
      </Show>
    )

    // The tree as a flat list of fixed-height rows, so only those near the list's viewport are mounted. Consecutive file
    // rows are separated by a border inside the row.
    type TreeRow =
      | { kind: "dir"; node: TreeNode; depth: number; top: number }
      | { kind: "file"; file: ChangedFile; depth: number; top: number; sep: boolean }
    const treeRows = createMemo(() => {
      const rows: TreeRow[] = []
      let top = 0
      let afterFile = false
      const walk = (node: TreeNode, depth: number) => {
        for (const dir of node.dirs) {
          rows.push({ kind: "dir", node: dir, depth, top })
          top += TREE_ROW_HEIGHT
          afterFile = false
          if (!folded[dir.path]) walk(dir, depth + 1)
        }
        for (const file of node.files) {
          rows.push({ kind: "file", file, depth, top, sep: afterFile })
          top += TREE_ROW_HEIGHT
          afterFile = true
        }
      }
      walk(tree(), 0)
      return { rows, height: top }
    })
    const [treeList, setTreeList] = createSignal<HTMLElement>()
    const treeViewport = createScrollViewport(treeList)
    const treeWindow = createMemo(
      () => listWindow(treeRows().rows, treeRows().height, treeViewport(), TREE_OVERSCAN_PX),
      undefined,
      { equals: sameWindow },
    )
    const visibleTreeRows = createMemo(() => {
      const { start, end } = treeWindow()
      return treeRows().rows.slice(start, end)
    })

    const DirRow = (rowProps: { node: TreeNode; depth: number }) => {
      const dir = rowProps.node
      const group = () => filesUnder(dir)
      return (
        <div
          class="wcp-row wcp-dir"
          style={{ "padding-left": `${8 + rowProps.depth * 12}px` }}
          onClick={() => setFolded(dir.path, !folded[dir.path])}
        >
          <Guides depth={rowProps.depth} />
          <ui.Icon name={folded[dir.path] ? "chevron-right" : "chevron-down"} size="small" class="wcp-chevron" />
          <Show when={!readOnly()}>
            <Checkbox state={stageStateOf(group())} label={dir.path} onToggle={() => toggle(group())} />
          </Show>
          <span class="wcp-name">{dir.name}</span>
          <span class="wcp-spacer" />
          <Show when={canRevert(group())}>
            <span class="wcp-row-revert" onClick={(event) => event.stopPropagation()}>
              <ui.Tooltip value={ctx.t("changes.revertFolder")}>
                <ui.IconButton
                  icon="arrow-undo-down"
                  size="small"
                  variant="ghost-muted"
                  label={ctx.t("changes.revertFolder")}
                  onClick={() => void revert(group())}
                />
              </ui.Tooltip>
            </span>
          </Show>
        </div>
      )
    }

    const FileRow = (rowProps: { file: ChangedFile; depth: number; sep: boolean }) => {
      const file = rowProps.file
      const badge = badgeOf(file.path)
      const counts = () => countsIn(file, mode())
      return (
        <div
          class="wcp-row wcp-file"
          classList={{
            "wcp-selected": selected() === file.path,
            "wcp-file-viewed": viewedState(file.path) === "VIEWED",
          }}
          data-sep={rowProps.sep ? "" : undefined}
          style={{ "padding-left": `${8 + rowProps.depth * 12 + 14}px` }}
          title={file.path}
          onClick={() => reveal(file.path)}
        >
          <Guides depth={rowProps.depth} />
          <Show when={!readOnly()}>
            <Checkbox state={stageStateOf([file])} label={file.path} onToggle={() => toggle([file])} />
          </Show>
          <ViewedBox path={file.path} />
          <span class="wcp-badge" style={{ color: badge.color }}>
            {badge.label}
          </span>
          <span class="wcp-name">{basename(file.path)}</span>
          <span class="wcp-spacer" />
          <span class="wcp-meta">
            <Show when={counts().added}>
              <span class="wcp-added">+{counts().added}</span>
            </Show>
            <Show when={counts().deleted}>
              <span class="wcp-deleted">−{counts().deleted}</span>
            </Show>
            <span class="wcp-status" data-status={statusOf(file, mode())} />
          </span>
          <Show when={file.unstaged && workMode() !== "staged" && !readOnly()}>
            <span class="wcp-row-revert" onClick={(event) => event.stopPropagation()}>
              <ui.Tooltip value={ctx.t("changes.revert")}>
                <ui.IconButton
                  icon="arrow-undo-down"
                  size="small"
                  variant="ghost-muted"
                  label={ctx.t("changes.revert")}
                  onClick={() => void revert([file])}
                />
              </ui.Tooltip>
            </span>
          </Show>
        </div>
      )
    }

    // A ring filled by the share of files marked viewed on the PR.
    const ViewedRing = (ringProps: { viewed: number; total: number }) => (
      <svg
        class="wcp-viewed-ring"
        data-done={ringProps.viewed === ringProps.total ? "" : undefined}
        width="14"
        height="14"
        viewBox="0 0 16 16"
        aria-hidden="true"
      >
        <circle class="wcp-viewed-ring-track" cx="8" cy="8" r="6" />
        <circle
          class="wcp-viewed-ring-fill"
          cx="8"
          cy="8"
          r="6"
          pathLength="100"
          stroke-dasharray={`${Math.round((ringProps.viewed / ringProps.total) * 100)} 100`}
          transform="rotate(-90 8 8)"
        />
      </svg>
    )

    // The file list's toggle joined with its stand-in for when the list is hidden: a searchable list to jump to a
    // file, with staging checkboxes. The label shows the file count and, on a PR, how many files are marked viewed.
    const FilesControl = () => {
      const isViewed = (path: string) => viewedState(path) === "VIEWED"
      // On a PR, files still to review come first, and Hide viewed drops the rest. Only worked out while the menu is open.
      const shown = createMemo(() => {
        if (!filesOpen()) return []
        const needle = filesQuery().trim().toLowerCase()
        const matches = listed().filter((file) => !needle || lowerPath(file).includes(needle))
        if (!viewedCount()) return matches
        const pending = matches.filter((file) => !isViewed(file.path))
        return hideViewed() ? pending : [...pending, ...matches.filter((file) => isViewed(file.path))]
      })
      const firstViewed = createMemo(() => (viewedCount() ? shown().findIndex((file) => isViewed(file.path)) : -1))
      const pendingCount = () => (firstViewed() === -1 ? shown().length : firstViewed())
      const label = () => {
        const files = ctx.plural("changes.filesChanged", listed().length)
        const count = viewedCount()
        return count ? `${files} · ${ctx.t("changes.viewedCountHint", count)}` : files
      }
      const Label = () => (
        <>
          <Show when={viewedCount()}>{(count) => <ViewedRing viewed={count().viewed} total={count().total} />}</Show>
          <span class="wcp-files-count">{listed().length}</span>
        </>
      )
      // Like the other searchable lists, the first match stays highlighted as the search changes, so Enter jumps to it.
      const [highlight, setHighlight] = createSignal(0)
      const [list, setList] = createSignal<HTMLDivElement>()
      createEffect(on([filesQuery, filesOpen, hideViewed], () => setHighlight(0)))
      // Rows with their offsets, so only those in view are mounted; a group heading precedes the files to review and
      // the viewed ones on a PR.
      type MenuItem =
        | { kind: "pending" | "viewed"; top: number }
        | { kind: "file"; file: ChangedFile; index: number; top: number; sep: boolean }
      const menuItems = createMemo(() => {
        const files = shown()
        const first = firstViewed()
        const grouped = !!viewedCount()
        const items: MenuItem[] = []
        let top = 0
        let afterFile = false
        files.forEach((file, index) => {
          const heading = grouped && index === 0 && first !== 0 ? "pending" : index === first ? "viewed" : undefined
          if (heading) {
            items.push({ kind: heading, top })
            top += MENU_GROUP_HEIGHT
            afterFile = false
          }
          items.push({ kind: "file", file, index, top, sep: afterFile })
          top += TREE_ROW_HEIGHT
          afterFile = true
        })
        return { items, height: top }
      })
      const menuViewport = createScrollViewport(list)
      const menuWindow = createMemo(
        () => listWindow(menuItems().items, menuItems().height, menuViewport(), TREE_OVERSCAN_PX),
        undefined,
        { equals: sameWindow },
      )
      const visibleMenuItems = createMemo(() => {
        const { start, end } = menuWindow()
        return menuItems().items.slice(start, end)
      })
      const scrollMenuTo = (index: number) => {
        const element = list()
        const item = menuItems().items.find((entry) => entry.kind === "file" && entry.index === index)
        if (!element || !item) return
        if (item.top < element.scrollTop) element.scrollTop = item.top
        else if (item.top + TREE_ROW_HEIGHT > element.scrollTop + element.clientHeight)
          element.scrollTop = item.top + TREE_ROW_HEIGHT - element.clientHeight
      }
      const jump = (path: string) => {
        reveal(path)
        setFilesOpen(false)
      }
      const onSearchKey = (event: KeyboardEvent) => {
        if (event.isComposing) return
        const count = shown().length
        if (event.key === "Enter") {
          const file = shown()[Math.min(highlight(), count - 1)]
          if (!file) return
          event.preventDefault()
          jump(file.path)
          return
        }
        const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0
        if (!step || count === 0) return
        event.preventDefault()
        const next = (Math.min(highlight(), count - 1) + step + count) % count
        setHighlight(next)
        scrollMenuTo(next)
      }
      const hasFiles = () => listed().length > 0
      return (
        <Show when={!narrow() || hasFiles()}>
          <div class="wcp-files-menu-slot">
            <div class="wcp-files-control">
              {/* Too narrow for the file list, the toggle gives way to the menu instead of sitting disabled. */}
              <Show when={!narrow()}>
                <ui.Tooltip value={ctx.t(filesToggleLabel())}>
                  <button
                    type="button"
                    class="wcp-files-toggle"
                    aria-label={ctx.t(filesToggleLabel())}
                    aria-pressed={treeShown()}
                    onClick={() => deps.fileList.set(!deps.fileList.shown())}
                  >
                    <ui.Icon name={treeShown() ? "file-tree-active" : "file-tree"} size="small" />
                  </button>
                </ui.Tooltip>
              </Show>
              <Show when={hasFiles()}>
                <Show
                  when={!treeShown()}
                  fallback={
                    <ui.Tooltip value={label()}>
                      <span class="wcp-files-button" role="img" aria-label={label()}>
                        <Label />
                      </span>
                    </ui.Tooltip>
                  }
                >
                  <ui.Tooltip value={label()}>
                    <button
                      type="button"
                      class="wcp-files-button"
                      aria-label={label()}
                      aria-expanded={filesOpen()}
                      onClick={() => setFilesOpen((open) => !open)}
                    >
                      <Label />
                      <ui.Icon name="chevron-down" size="small" class="wcp-chevron" />
                    </button>
                  </ui.Tooltip>
                </Show>
              </Show>
            </div>
            <Show when={filesOpen() && !treeShown() && hasFiles()}>
              <div class="wcp-files-menu" aria-label={label()}>
                <div class="wcp-files-head">
                  <input
                    ref={(element) => requestAnimationFrame(() => element.focus())}
                    type="search"
                    class="wcp-files-search"
                    placeholder={ctx.t("changes.search")}
                    aria-label={ctx.t("changes.search")}
                    value={filesQuery()}
                    onInput={(event) => setFilesQuery(event.currentTarget.value)}
                    onKeyDown={onSearchKey}
                  />
                  <Show when={viewedCount()}>
                    <label class="wcp-files-hide">
                      <input
                        type="checkbox"
                        class="wcp-check"
                        checked={hideViewed()}
                        onChange={(event) => setHideViewed(event.currentTarget.checked)}
                      />
                      {ctx.t("changes.hideViewed")}
                    </label>
                  </Show>
                </div>
                <div class="wcp-files-list" ref={setList}>
                  <Show when={shown().length === 0 && hideViewed() && !filesQuery().trim()}>
                    <div class="wcp-menu-note">{ctx.t("changes.allViewed")}</div>
                  </Show>
                  <div style={{ "padding-top": `${menuWindow().top}px`, "padding-bottom": `${menuWindow().bottom}px` }}>
                    <For each={visibleMenuItems()}>
                      {(item) => {
                        if (item.kind !== "file")
                          return (
                            <div class="wcp-files-group">
                              {item.kind === "pending"
                                ? ctx.t("changes.toReview", { count: pendingCount() })
                                : ctx.t("changes.viewedGroup", { count: shown().length - pendingCount() })}
                            </div>
                          )
                        const file = item.file
                        const badge = badgeOf(file.path)
                        const folder = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : ""
                        return (
                          <div
                            class="wcp-row wcp-file"
                            classList={{
                              "wcp-selected": selected() === file.path,
                              "wcp-file-viewed": isViewed(file.path),
                            }}
                            data-sep={item.sep ? "" : undefined}
                            data-highlight={Math.min(highlight(), shown().length - 1) === item.index ? "" : undefined}
                            title={file.path}
                            onPointerMove={() => setHighlight(item.index)}
                            onClick={() => jump(file.path)}
                          >
                            <Show when={!readOnly()}>
                              <Checkbox
                                state={stageStateOf([file])}
                                label={file.path}
                                onToggle={() => toggle([file])}
                              />
                            </Show>
                            <ViewedBox path={file.path} />
                            <span class="wcp-badge" style={{ color: badge.color }}>
                              {badge.label}
                            </span>
                            <span class="wcp-name">{basename(file.path)}</span>
                            <span class="wcp-files-dir">{folder}</span>
                            <span class="wcp-spacer" />
                            <span class="wcp-status" data-status={statusOf(file, mode())} />
                          </div>
                        )
                      }}
                    </For>
                  </div>
                </div>
              </div>
            </Show>
          </div>
        </Show>
      )
    }

    const CommitStatus = () => (
      <span class="wcp-commit-status" data-ready={stagedCount() > 0 ? "" : undefined}>
        {stagedCount() > 0 ? ctx.plural("changes.commit.staged", stagedCount()) : ctx.t("changes.commit.nothingStaged")}
      </span>
    )

    // One commit box, shown in the file list or, when that is hidden, docked under the diffs at full width.
    // Both states open with the same "arrow, Commit, status" row so the toggle stays put.
    const CommitBox = (boxProps: { place: CommitPlace }) => (
      <Show
        when={deps.prefs.commitOpen(boxProps.place)}
        fallback={
          <button
            type="button"
            class="wcp-commit-collapsed"
            aria-label={ctx.t("changes.commit.expand")}
            onClick={() => deps.prefs.setCommitOpen(boxProps.place, true)}
          >
            <span class="wcp-commit-title">
              <ui.Icon name="chevron-down" size="small" class="wcp-flip" />
              <span>{ctx.t("changes.commit.commit")}</span>
            </span>
            <CommitStatus />
          </button>
        }
      >
        <div class="wcp-commit">
          <div class="wcp-commit-head">
            <ui.Tooltip value={ctx.t("changes.commit.collapse")}>
              <button
                type="button"
                class="wcp-commit-title wcp-commit-toggle"
                aria-label={ctx.t("changes.commit.collapse")}
                onClick={() => deps.prefs.setCommitOpen(boxProps.place, false)}
              >
                <ui.Icon name="chevron-down" size="small" />
                <span>{ctx.t("changes.commit.commit")}</span>
              </button>
            </ui.Tooltip>
            <CommitStatus />
            <Show when={unstagedFiles().length > 0}>
              <button
                type="button"
                class="wcp-commit-link"
                disabled={busy() || !!committing()}
                onClick={() => toggle(unstagedFiles())}
              >
                {ctx.t("changes.commit.stageAll")}
              </button>
            </Show>
            <ui.Tooltip value={ctx.t("changes.commit.draftHint")}>
              <button
                type="button"
                class="wcp-commit-draft"
                disabled={drafting() || !!committing() || !!polishingCommit() || changes.files.length === 0}
                aria-busy={drafting()}
                onClick={() => void draftCommitMessage()}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M8 1.5L9.5 6.5L14.5 8L9.5 9.5L8 14.5L6.5 9.5L1.5 8L6.5 6.5L8 1.5Z"
                    stroke="currentColor"
                    stroke-width="1.35"
                    stroke-linejoin="round"
                  />
                </svg>
                <span>{ctx.t(drafting() ? "changes.commit.drafting" : "changes.commit.draft")}</span>
              </button>
            </ui.Tooltip>
          </div>
          <deps.PolishField
            kind="commit"
            onBusyChange={(busy) => setPolishingCommit(busy ? boxProps.place : undefined)}
            target={props.directory}
            value={commitMsg()}
            disabled={!!committing() || drafting() || (!!polishingCommit() && polishingCommit() !== boxProps.place)}
          >
            <textarea
              ref={commitInputRef}
              class="wcp-commit-input"
              rows={3}
              value={commitMsg()}
              placeholder={ctx.t("changes.commit.placeholder")}
              disabled={!!committing()}
              onInput={(event) => updateCommitMsg(event.currentTarget.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault()
                  void submitCommit(event.shiftKey)
                }
              }}
            />
          </deps.PolishField>
          <div class="wcp-commit-actions">
            <ui.Tooltip value={commitDisabledReason() ?? `${ctx.t("changes.commit.commit")} (${modEnter})`}>
              <span class="wcp-commit-btn-wrap">
                <button
                  type="button"
                  class="wcp-commit-btn wcp-commit-primary"
                  disabled={!canCommit()}
                  aria-busy={committing() === "commit"}
                  onClick={() => void submitCommit(false)}
                >
                  <span class="wcp-commit-label">
                    {ctx.t(committing() === "commit" ? "changes.commit.committing" : "changes.commit.commit")}
                  </span>
                  <KeyHint keys={enterKeys} mac={isMac} class="wcp-commit-hint" />
                </button>
              </span>
            </ui.Tooltip>
            <ui.Tooltip value={commitDisabledReason() ?? `${ctx.t("changes.commit.commitAndPush")} (${modShiftEnter})`}>
              <span class="wcp-commit-btn-wrap">
                <button
                  type="button"
                  class="wcp-commit-btn"
                  disabled={!canCommit()}
                  aria-busy={committing() === "push"}
                  onClick={() => void submitCommit(true)}
                >
                  <span class="wcp-commit-label">
                    {ctx.t(committing() === "push" ? "changes.commit.pushing" : "changes.commit.commitAndPush")}
                  </span>
                  <KeyHint keys={shiftEnterKeys} mac={isMac} class="wcp-commit-hint" />
                </button>
              </span>
            </ui.Tooltip>
          </div>
        </div>
      </Show>
    )

    return (
      <div
        ref={(el) => {
          panelRef = el
          observeWidth(el)
        }}
        tabIndex={-1}
        class="wcp"
        classList={{ "wcp-busy": busy() }}
        style={{ "--wcp-mono": ctx.appearance.font("mono") }}
      >
        <div class="wcp-bar" ref={bindBar}>
          <div class="wcp-mode" ref={(element) => (modeEl = element)}>
            <Show when={fold() >= 3} fallback={<ModeButton />}>
              <ui.Tooltip value={currentName()}>
                <ModeButton />
              </ui.Tooltip>
            </Show>
            <Show when={menuOpen()}>
              <div class="wcp-mode-menu" role="menu">
                <Show when={!prKey} fallback={<CommitOptions />}>
                  <For each={MODES}>
                    {(value) => (
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={!readOnly() && workMode() === value}
                        class="wcp-mode-option"
                        onPointerEnter={() => setCommitsOpen(false)}
                        onClick={() => {
                          setWorkMode(value)
                          setCommitView(undefined)
                          setTurnView(false)
                          setMenuOpen(false)
                        }}
                      >
                        <ModeLabel value={value} />
                        <span class="wcp-spacer" />
                        <Show when={!readOnly() && workMode() === value}>
                          <ui.Icon name="check-small" size="small" />
                        </Show>
                      </button>
                    )}
                  </For>
                  <Show when={deps.lastTurn}>
                    <button
                      type="button"
                      role="menuitemradio"
                      aria-checked={turnView()}
                      class="wcp-mode-option"
                      title={ctx.t("changes.mode.turnHint")}
                      onPointerEnter={() => setCommitsOpen(false)}
                      onClick={() => {
                        setCommitView(undefined)
                        setTurnView(true)
                        setMenuOpen(false)
                      }}
                    >
                      <TurnLabel />
                      <span class="wcp-spacer" />
                      <Show when={turnView()}>
                        <ui.Icon name="check-small" size="small" />
                      </Show>
                    </button>
                  </Show>
                  <div class="wcp-commits-item">
                    <button
                      type="button"
                      role="menuitem"
                      aria-haspopup="menu"
                      aria-expanded={commitsOpen()}
                      class="wcp-mode-option"
                      classList={{ "wcp-open": commitsOpen() }}
                      onPointerEnter={() => setCommitsOpen(true)}
                      onClick={() => setCommitsOpen(!commitsOpen())}
                    >
                      <ui.Icon name={deps.icons.commit} size="small" class="wcp-mode-icon" />
                      <span class="wcp-mode-name">{ctx.t("changes.commits")}</span>
                      <span class="wcp-spacer" />
                      <Show when={commitView()}>
                        <ui.Icon name="check-small" size="small" />
                      </Show>
                      <ui.Icon name="chevron-right" size="small" class="wcp-chevron" />
                    </button>
                    <Show when={commitsOpen()}>
                      <div class="wcp-mode-menu wcp-submenu" role="menu">
                        <CommitOptions />
                      </div>
                    </Show>
                  </div>
                </Show>
              </div>
            </Show>
          </div>
          <Show
            when={preview()}
            fallback={
              <Show when={changes.branch}>
                {(name) => (
                  <span class="wcp-branch-slot" ref={(element) => (branchEl = element)}>
                    <Show
                      when={fold() >= 4}
                      fallback={
                        <ui.Button
                          variant="ghost"
                          size="small"
                          onClick={() => deps.switchBranch(props.directory)}
                          class="wcp-branch"
                        >
                          <ui.Icon name="branch" size="small" class="wcp-branch-icon" />
                          <BranchName name={name()} />
                          <ui.Icon name="chevron-down" size="small" class="wcp-chevron" />
                        </ui.Button>
                      }
                    >
                      <ui.Tooltip value={name()}>
                        <ui.IconButton
                          icon="branch"
                          size="small"
                          variant="ghost"
                          label={name()}
                          onClick={() => deps.switchBranch(props.directory)}
                          class="wcp-branch wcp-branch-compact"
                        />
                      </ui.Tooltip>
                    </Show>
                  </span>
                )}
              </Show>
            }
          >
            {(pr) => (
              <span class="wcp-branch-slot wcp-preview" ref={(element) => (branchEl = element)}>
                <ui.Tooltip
                  value={
                    remote()
                      ? ctx.t("changes.prFromGitHub", { number: pr().number, branch: pr().branch })
                      : ctx.t("changes.prFromFolder", {
                          number: pr().number,
                          branch: pr().branch,
                          folder: basename(props.directory),
                        })
                  }
                >
                  <span class="wcp-branch wcp-preview-chip" classList={{ "wcp-preview-remote": remote() }}>
                    <ui.Icon name={deps.icons.pr} size="small" class="wcp-branch-icon" />
                    <span class="wcp-preview-number">#{pr().number}</span>
                    <Show when={fold() < 4}>
                      <BranchName name={pr().branch} />
                    </Show>
                  </span>
                </ui.Tooltip>
              </span>
            )}
          </Show>
          <Show when={fold() < 1}>
            <span class="wcp-context-slot" ref={(element) => (contextEl = element)}>
              <span class="wcp-bar-sep" />
              <div class="wcp-context-group">
                <ui.Tooltip
                  value={ctx.t(showAllLines() ? "changes.restoreContext" : "changes.lessContext", {
                    count: contextLines(),
                  })}
                >
                  <ui.IconButton
                    icon={deps.icons.contextLess}
                    size="small"
                    variant="ghost-muted"
                    disabled={!showAllLines() && contextStep() === 0}
                    label={ctx.t(showAllLines() ? "changes.restoreContext" : "changes.lessContext", {
                      count: contextLines(),
                    })}
                    onClick={lessContext}
                  />
                </ui.Tooltip>
                <ui.Tooltip value={ctx.t("changes.moreContext", { count: contextLines() })}>
                  <ui.IconButton
                    icon={deps.icons.contextMore}
                    size="small"
                    variant="ghost-muted"
                    disabled={showAllLines() || contextStep() === CONTEXT_STEPS.length - 1}
                    label={ctx.t("changes.moreContext", { count: contextLines() })}
                    onClick={moreContext}
                  />
                </ui.Tooltip>
                <span class="wcp-icon-toggle" data-active={showAllLines() ? "" : undefined}>
                  <ui.Tooltip
                    value={
                      showAllLines()
                        ? ctx.t("changes.restoreContext", { count: contextLines() })
                        : ctx.t("changes.showAllLines")
                    }
                  >
                    <ui.IconButton
                      icon={deps.icons.contextAll}
                      size="small"
                      variant="ghost-muted"
                      pressed={showAllLines()}
                      label={
                        showAllLines()
                          ? ctx.t("changes.restoreContext", { count: contextLines() })
                          : ctx.t("changes.showAllLines")
                      }
                      onClick={() => setShowAllLines((on) => !on)}
                    />
                  </ui.Tooltip>
                </span>
              </div>
            </span>
          </Show>
          <span class="wcp-spacer" />
          <Show when={fold() < 2}>
            <span class="wcp-view-group" ref={(element) => (viewEl = element)}>
              <span
                class="wcp-icon-toggle"
                data-active={deps.prefs.layout() === "split" ? "" : undefined}
                data-paused={splitPaused() ? "" : undefined}
              >
                <ui.Tooltip value={splitTooltip()}>
                  <ui.IconButton
                    icon={deps.icons.split}
                    size="small"
                    variant="ghost-muted"
                    pressed={deps.prefs.layout() === "split"}
                    label={splitTooltip()}
                    onClick={() => deps.prefs.setLayout(deps.prefs.layout() === "split" ? "unified" : "split")}
                  />
                </ui.Tooltip>
              </span>
              <ui.Tooltip value={ctx.t(allCollapsed() ? "changes.expandAll" : "changes.collapseAll")}>
                <ui.IconButton
                  icon={allCollapsed() ? "expand" : "collapse"}
                  size="small"
                  variant="ghost-muted"
                  disabled={listed().length === 0}
                  label={ctx.t(allCollapsed() ? "changes.expandAll" : "changes.collapseAll")}
                  onClick={toggleAll}
                />
              </ui.Tooltip>
              <span class="wcp-bar-sep" />
            </span>
            <span class="wcp-view-group" ref={(element) => (expandEl = element)}>
              <Show when={!prKey && deps.openIn?.(props.directory)}>
                {(action) => (
                  <ui.Tooltip value={action().label}>
                    <ui.IconButton
                      icon={action().icon}
                      size="small"
                      variant="ghost-muted"
                      label={action().label}
                      onClick={() => action().run()}
                    />
                  </ui.Tooltip>
                )}
              </Show>
            </span>
          </Show>
          <div class="wcp-more">
            <ui.Tooltip value={ctx.t("changes.more")}>
              <ui.IconButton
                icon="outline-dots"
                size="small"
                variant="ghost-muted"
                pressed={moreOpen()}
                label={ctx.t("changes.more")}
                onClick={() => setMoreOpen((open) => !open)}
              />
            </ui.Tooltip>
            <Show when={moreOpen()}>
              <div class="wcp-more-menu" role="menu" aria-label={ctx.t("changes.more")}>
                <div class="wcp-menu-head">{ctx.t("changes.section.diff")}</div>
                <Show when={fold() >= 2}>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={deps.prefs.layout() === "split"}
                    class="wcp-more-row"
                    title={splitPaused() ? ctx.t("changes.splitPaused") : undefined}
                    onClick={() => deps.prefs.setLayout(deps.prefs.layout() === "split" ? "unified" : "split")}
                  >
                    <ui.Icon name={deps.icons.split} size="small" class="wcp-more-icon" />
                    <span class="wcp-more-label">{ctx.t("changes.split")}</span>
                    <span
                      class="wcp-toggle"
                      data-on={deps.prefs.layout() === "split" ? "" : undefined}
                      data-paused={splitPaused() ? "" : undefined}
                      aria-hidden="true"
                    />
                  </button>
                </Show>
                <Show when={fold() >= 1}>
                  <button
                    type="button"
                    role="menuitem"
                    class="wcp-more-row"
                    disabled={!showAllLines() && contextStep() === 0}
                    onClick={lessContext}
                  >
                    <ui.Icon name={deps.icons.contextLess} size="small" class="wcp-more-icon" />
                    <span class="wcp-more-label">
                      {ctx.t(showAllLines() ? "changes.restoreContext" : "changes.lessContext", {
                        count: contextLines(),
                      })}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    class="wcp-more-row"
                    disabled={showAllLines() || contextStep() === CONTEXT_STEPS.length - 1}
                    onClick={moreContext}
                  >
                    <ui.Icon name={deps.icons.contextMore} size="small" class="wcp-more-icon" />
                    <span class="wcp-more-label">{ctx.t("changes.moreContext", { count: contextLines() })}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={showAllLines()}
                    class="wcp-more-row"
                    onClick={() => setShowAllLines((on) => !on)}
                  >
                    <ui.Icon name={deps.icons.contextAll} size="small" class="wcp-more-icon" />
                    <span class="wcp-more-label">{ctx.t("changes.showAllLines")}</span>
                    <span class="wcp-toggle" data-on={showAllLines() ? "" : undefined} aria-hidden="true" />
                  </button>
                </Show>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={deps.prefs.wrap()}
                  class="wcp-more-row"
                  onClick={() => deps.prefs.setWrap(!deps.prefs.wrap())}
                >
                  <svg class="wcp-more-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M2.5 4.5h11M2.5 8h8a2 2 0 1 1 0 4H8.5M10 10.5L8.5 12L10 13.5M2.5 11.5h3.5"
                      stroke="currentColor"
                      stroke-width="1.25"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                  <span class="wcp-more-label">{ctx.t("changes.wordWrap")}</span>
                  <span class="wcp-toggle" data-on={deps.prefs.wrap() ? "" : undefined} aria-hidden="true" />
                </button>
                <Show when={!remote()}>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={deps.prefs.ignoreWhitespace()}
                    class="wcp-more-row"
                    onClick={() => deps.prefs.setIgnoreWhitespace(!deps.prefs.ignoreWhitespace())}
                  >
                    <svg
                      class="wcp-more-icon"
                      width="14"
                      height="14"
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path
                        d="M3 10.5v2h10v-2M5.5 6.5h5"
                        stroke="currentColor"
                        stroke-width="1.25"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                      <circle cx="4" cy="6.5" r=".9" fill="currentColor" />
                      <circle cx="12" cy="6.5" r=".9" fill="currentColor" />
                    </svg>
                    <span class="wcp-more-label">{ctx.t("changes.ignoreWhitespace")}</span>
                    <span
                      class="wcp-toggle"
                      data-on={deps.prefs.ignoreWhitespace() ? "" : undefined}
                      aria-hidden="true"
                    />
                  </button>
                </Show>
                <div class="wcp-more-sep" role="separator" />
                <div class="wcp-menu-head">{ctx.t("changes.section.actions")}</div>
                <Show when={fold() >= 2}>
                  <button
                    type="button"
                    role="menuitem"
                    class="wcp-more-row"
                    disabled={listed().length === 0}
                    onClick={() => {
                      toggleAll()
                      setMoreOpen(false)
                    }}
                  >
                    <ui.Icon name={allCollapsed() ? "expand" : "collapse"} size="small" class="wcp-more-icon" />
                    <span class="wcp-more-label">
                      {ctx.t(allCollapsed() ? "changes.expandAll" : "changes.collapseAll")}
                    </span>
                  </button>
                  <Show when={!prKey && deps.openIn?.(props.directory)}>
                    {(action) => (
                      <button
                        type="button"
                        role="menuitem"
                        class="wcp-more-row"
                        onClick={() => {
                          setMoreOpen(false)
                          action().run()
                        }}
                      >
                        <ui.Icon name={action().icon} size="small" class="wcp-more-icon" />
                        <span class="wcp-more-label">{action().label}</span>
                      </button>
                    )}
                  </Show>
                </Show>
                <button
                  type="button"
                  role="menuitem"
                  class="wcp-more-row"
                  onClick={() => {
                    refreshAll()
                    setMoreOpen(false)
                  }}
                >
                  <ui.Icon name="outline-rotate-clockwise" size="small" class="wcp-more-icon" />
                  <span class="wcp-more-label">{ctx.t("changes.refresh")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="wcp-more-row"
                  disabled={listed().length === 0}
                  onClick={() => {
                    void copyFileList()
                    setMoreOpen(false)
                  }}
                >
                  <ui.Icon name="copy" size="small" class="wcp-more-icon" />
                  <span class="wcp-more-label">{ctx.t("changes.copyFiles")}</span>
                </button>
                <Show when={!readOnly() && workMode() !== "staged"}>
                  <div class="wcp-more-sep" role="separator" />
                  <button
                    type="button"
                    role="menuitem"
                    class="wcp-more-row wcp-more-danger"
                    disabled={!canRevert(listed())}
                    onClick={() => {
                      setMoreOpen(false)
                      void revert(listed())
                    }}
                  >
                    <ui.Icon name="arrow-undo-down" size="small" class="wcp-more-icon" />
                    <span class="wcp-more-label">{ctx.t("changes.revertAll")}</span>
                  </button>
                </Show>
              </div>
            </Show>
          </div>
          <FilesControl />
        </div>
        <Show when={remote() && props.offer}>
          {(offer) => (
            <div class="wcp-unlisted wcp-offer" role="status">
              <ui.Icon name="branch" size="small" />
              <span>{ctx.t("changes.cloneOffer", { folder: basename(offer().folder) })}</span>
              <button type="button" class="wcp-empty-action" onClick={() => offer().use()}>
                {ctx.t("changes.cloneUse")}
              </button>
            </div>
          )}
        </Show>
        <Show
          when={listReady()}
          fallback={
            <div class="wcp-empty wcp-empty-state">
              <Show
                when={!(commitView() && previewError()) && !error()}
                fallback={
                  <>
                    <span class="wcp-preview-error">{(commitView() && previewError()) || error()}</span>
                    <Show when={prKey}>
                      <button type="button" class="wcp-empty-action" onClick={refreshAll}>
                        {ctx.t("changes.retry")}
                      </button>
                    </Show>
                  </>
                }
              >
                <span class="wcp-loading">
                  <span class="wts-spinner" aria-hidden="true" />
                  {commitView() && previewFetching()
                    ? ctx.t("changes.previewFetching", { number: preview()?.number ?? "" })
                    : ctx.t("changes.loading")}
                </span>
              </Show>
            </div>
          }
        >
          <Show
            when={files().length > 0}
            fallback={
              <div class="wcp-empty wcp-empty-state">{ctx.t(turnView() ? "changes.turnNone" : "changes.none")}</div>
            }
          >
            <Show when={unlisted() > 0}>
              <div class="wcp-unlisted" role="status">
                <ui.Icon name="warning" size="small" />
                <span>
                  {ctx.t("changes.unlisted", {
                    shown: files().length.toLocaleString(),
                    total: (files().length + unlisted()).toLocaleString(),
                  })}
                </span>
              </div>
            </Show>
            <Show when={prKey && (previewError() || (props.pr && deps.prDetails?.error?.(props.pr)))}>
              {(message) => (
                <div class="wcp-unlisted" role="status" title={message()}>
                  <ui.Icon name="warning" size="small" />
                  <span>{ctx.t("changes.refreshFailed", { number: preview()?.number ?? "" })}</span>
                  <button type="button" class="wcp-empty-action" onClick={refreshAll}>
                    {ctx.t("changes.retry")}
                  </button>
                </div>
              )}
            </Show>
            <Show when={remote() && remoteFiles.truncated}>
              <div class="wcp-unlisted" role="status">
                <ui.Icon name="warning" size="small" />
                <span>{ctx.t("changes.remoteTruncated", { shown: files().length.toLocaleString() })}</span>
              </div>
            </Show>
            <div class="wcp-body">
              <div class="wcp-diff-wrap" style={{ "--wcp-dock-h": `${dockHeight()}px` }}>
                <section
                  class="wcp-diff"
                  ref={setScroller}
                  onPointerDown={(event) => {
                    const target = event.target
                    if (event.button !== 0 || !(target instanceof Element)) return
                    if (!event.currentTarget.contains(target) || target.closest(".wcp-lines")) return
                    clearLineSelection()
                  }}
                >
                  <Show
                    when={listed().length > 0}
                    fallback={
                      <div class="wcp-empty wcp-empty-state">
                        <span>{ctx.t("changes.noneInMode")}</span>
                        <Show when={query().trim() || hasFilter()}>
                          <button
                            type="button"
                            class="wcp-empty-action"
                            onClick={() => {
                              setQuery("")
                              resetFilters()
                            }}
                          >
                            {ctx.t("changes.resetFilters")}
                          </button>
                        </Show>
                      </div>
                    }
                  >
                    <Show when={sectionWindow().top > 0}>
                      <div class="wcp-file-spacer" style={{ height: `${sectionWindow().top}px` }} aria-hidden="true" />
                    </Show>
                    <For each={windowFiles()}>
                      {(file) => {
                        const counts = () => countsIn(file, mode())
                        const badge = badgeOf(file.path)
                        const fileSelection = createMemo(() => selectionFor(file.path))
                        return (
                          <div
                            class="wcp-file"
                            data-path={file.path}
                            ref={(element) => bindSection(file.path, element)}
                          >
                            <div
                              class="wcp-file-head"
                              classList={{
                                "wcp-selected-head": selected() === file.path,
                                "wcp-file-viewed": viewedState(file.path) === "VIEWED",
                              }}
                              onClick={() => setCollapsedFiles(file.path, !collapsedFiles[file.path])}
                            >
                              <ui.Icon
                                name={collapsedFiles[file.path] ? "chevron-right" : "chevron-down"}
                                size="small"
                                class="wcp-chevron"
                              />
                              <Show when={!readOnly()}>
                                <Checkbox
                                  state={stageStateOf([file])}
                                  label={file.path}
                                  onToggle={() => toggle([file])}
                                />
                              </Show>
                              <span class="wcp-badge" style={{ color: badge.color }}>
                                {badge.label}
                              </span>
                              <span class="wcp-path" title={file.path}>
                                <bdi>
                                  <span class="wcp-path-dir">{dirOf(file.path)}</span>
                                  <span class="wcp-path-name">{basename(file.path)}</span>
                                </bdi>
                              </span>
                              <Show when={file.oldPath && file.oldPath !== file.path}>
                                <span class="wcp-rename" title={file.oldPath}>
                                  ← {basename(file.oldPath!)}
                                </span>
                              </Show>
                              <span
                                class="wcp-copy-path"
                                data-copied={copiedPath() === file.path ? "" : undefined}
                                onClick={(event) => event.stopPropagation()}
                              >
                                <ui.Tooltip
                                  value={ctx.t(copiedPath() === file.path ? "changes.copied" : "changes.copyPath")}
                                >
                                  <ui.IconButton
                                    icon={copiedPath() === file.path ? "check" : "copy"}
                                    size="small"
                                    variant="ghost-muted"
                                    label={ctx.t("changes.copyPath")}
                                    onClick={() => void copyPath(file.path)}
                                  />
                                </ui.Tooltip>
                              </span>
                              <Show
                                when={
                                  !preview() &&
                                  statusOf(file, mode()) !== "D" &&
                                  deps.openIn?.(props.directory, file.path)
                                }
                              >
                                {(action) => (
                                  <span class="wcp-open-file" onClick={(event) => event.stopPropagation()}>
                                    <ui.Tooltip value={action().label}>
                                      <ui.IconButton
                                        icon={action().icon}
                                        size="small"
                                        variant="ghost-muted"
                                        label={action().label}
                                        onClick={() => action().run()}
                                      />
                                    </ui.Tooltip>
                                  </span>
                                )}
                              </Show>
                              <Show when={mode() !== "turn" && !remote() && isSvgPath(file.path)}>
                                <span
                                  class="wcp-svg-toggle"
                                  data-on={svgPreviews[file.path] ? "" : undefined}
                                  onClick={(event) => event.stopPropagation()}
                                >
                                  <ui.Tooltip
                                    value={ctx.t(
                                      svgPreviews[file.path] ? "changes.showSvgDiff" : "changes.showSvgPreview",
                                    )}
                                  >
                                    <ui.IconButton
                                      icon={svgPreviews[file.path] ? "code-lines" : "photo"}
                                      size="small"
                                      variant="ghost-muted"
                                      label={ctx.t(
                                        svgPreviews[file.path] ? "changes.showSvgDiff" : "changes.showSvgPreview",
                                      )}
                                      onClick={() => setSvgPreviews(file.path, !svgPreviews[file.path])}
                                    />
                                  </ui.Tooltip>
                                </span>
                              </Show>
                              <Show when={counts().added}>
                                <span class="wcp-added">+{counts().added}</span>
                              </Show>
                              <Show when={counts().deleted}>
                                <span class="wcp-deleted">−{counts().deleted}</span>
                              </Show>
                              <Show when={viewedState(file.path) === "DISMISSED"}>
                                <span class="wcp-viewed-changed" title={ctx.t("changes.viewedChangedHint")}>
                                  {ctx.t("changes.viewedChanged")}
                                </span>
                              </Show>
                              <span class="wcp-spacer" />
                              <span class="wcp-head-actions" onClick={(event) => event.stopPropagation()}>
                                <Show when={viewedState(file.path)}>
                                  {(state) => (
                                    <ui.Tooltip value={viewedDisabledReason() ?? ctx.t("changes.viewedHint")}>
                                      <label
                                        class="wcp-viewed"
                                        data-on={state() === "VIEWED" ? "" : undefined}
                                        data-disabled={viewedDisabledReason() ? "" : undefined}
                                      >
                                        <Checkbox
                                          state={state() === "VIEWED" ? "all" : "none"}
                                          label={ctx.t("changes.viewed")}
                                          disabled={!!viewedDisabledReason()}
                                          onToggle={() => void toggleViewed(file.path)}
                                        />
                                        <span class="wcp-viewed-label">{ctx.t("changes.viewed")}</span>
                                      </label>
                                    </ui.Tooltip>
                                  )}
                                </Show>
                                <span class="wcp-explain-wrap" data-open={explainMenu() === file.path ? "" : undefined}>
                                  <ui.Button
                                    size="small"
                                    variant="ghost"
                                    class="wcp-explain-main"
                                    disabled={!canExplain()}
                                    onClick={() => explainFile(file)}
                                  >
                                    {ctx.t("changes.explain")}
                                  </ui.Button>
                                  <button
                                    type="button"
                                    class="wcp-explain-caret"
                                    disabled={!canExplain()}
                                    aria-label={ctx.t("changes.explainMore")}
                                    aria-haspopup="menu"
                                    aria-expanded={explainMenu() === file.path}
                                    onClick={() =>
                                      setExplainMenu((open) => (open === file.path ? undefined : file.path))
                                    }
                                  >
                                    <ui.Icon name="chevron-down" size="small" />
                                  </button>
                                  <Show when={explainMenu() === file.path}>
                                    <div
                                      class="wcp-more-menu wcp-explain-menu"
                                      role="menu"
                                      aria-label={ctx.t("changes.explainMore")}
                                    >
                                      <button
                                        type="button"
                                        role="menuitem"
                                        class="wcp-more-row"
                                        title={ctx.t("changes.askFileHint")}
                                        onClick={() => {
                                          setExplainMenu(undefined)
                                          setFileAsk(file.path)
                                        }}
                                      >
                                        <span class="wcp-more-label">{ctx.t("changes.comment")}</span>
                                      </button>
                                      <button
                                        type="button"
                                        role="menuitem"
                                        class="wcp-more-row"
                                        title={ctx.t("changes.attachHint")}
                                        onClick={() => {
                                          setExplainMenu(undefined)
                                          sendSelection(file, "", false, true)
                                        }}
                                      >
                                        <span class="wcp-more-label">{ctx.t("changes.attach")}</span>
                                      </button>
                                    </div>
                                  </Show>
                                </span>
                                <Show when={file.unstaged && workMode() !== "staged" && !readOnly()}>
                                  <ui.Tooltip value={ctx.t("changes.revert")}>
                                    <ui.IconButton
                                      icon="arrow-undo-down"
                                      size="small"
                                      variant="ghost-muted"
                                      label={ctx.t("changes.revert")}
                                      onClick={() => void revert([file])}
                                    />
                                  </ui.Tooltip>
                                </Show>
                              </span>
                            </div>
                            <Show when={fileAsk() === file.path}>
                              <div class="wcp-sel-bar-row wcp-file-ask">
                                <div class="wcp-inline-comment" data-target="agent">
                                  <div class="wcp-inline-head">
                                    <ui.Icon name="file-document" size="small" />
                                    <span class="wcp-inline-head-title">
                                      {ctx.t("changes.askFileTitle", { file: basename(file.path) })}
                                    </span>
                                  </div>
                                  <textarea
                                    ref={(el) => queueMicrotask(() => el.focus())}
                                    class="wcp-inline-input"
                                    rows={2}
                                    value={fileAskText()}
                                    placeholder={ctx.t("changes.askFilePlaceholder")}
                                    onInput={(event) => setFileAskText(event.currentTarget.value)}
                                    onKeyDown={(event) => {
                                      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                                        event.preventDefault()
                                        askAboutFile(file)
                                      }
                                    }}
                                  />
                                  <div class="wcp-inline-actions">
                                    <span class="wcp-spacer" />
                                    <button type="button" class="wcp-sel-btn" onClick={() => setFileAsk(undefined)}>
                                      {ctx.t("changes.cancel")}
                                    </button>
                                    <button
                                      type="button"
                                      class="wcp-sel-btn wcp-sel-primary"
                                      disabled={!fileAskText().trim() || !canExplain()}
                                      onClick={() => askAboutFile(file)}
                                    >
                                      {ctx.t("changes.send")}
                                      <KeyHint keys={enterKeys} mac={isMac} />
                                    </button>
                                  </div>
                                </div>
                              </div>
                            </Show>
                            <Show when={!collapsedFiles[file.path]}>
                              <DiffBody
                                directory={props.directory}
                                file={file}
                                mode={mode()}
                                range={range()}
                                patch={
                                  remote()
                                    ? (remotePatches()[file.path] ?? "")
                                    : turnView()
                                      ? (turnPatches()[file.path] ?? "")
                                      : undefined
                                }
                                noPatch={
                                  remote() &&
                                  remotePatches()[file.path] === undefined &&
                                  !(file.oldPath && file.stagedAdded + file.stagedDeleted === 0)
                                    ? { text: ctx.t("changes.remoteNoPatch"), url: preview()?.url }
                                    : undefined
                                }
                                root={scroller()}
                                viewport={scrollViewport}
                                layout={layout()}
                                wrap={deps.prefs.wrap()}
                                ignoreWhitespace={!remote() && deps.prefs.ignoreWhitespace()}
                                contextLines={contextLines()}
                                showAllLines={showAllLines()}
                                selection={fileSelection}
                                dragging={() => draggingPath() === file.path}
                                commentOpen={() => commentOpen() && !!fileSelection()}
                                setCommentOpen={setCommentOpen}
                                canChat={canExplain}
                                onStartSelect={(index, all, shift, fromIndex) =>
                                  startLineSelect(file.path, index, all, shift, fromIndex)
                                }
                                onExtendSelect={(index, all) => extendLineSelect(file.path, index, all)}
                                onResetSelect={() => clearLineSelection(file.path)}
                                onComment={(text) => sendSelection(file, text, true)}
                                prComment={prCommentState}
                                onPrComment={(text, position) => postPrComment(file, text, position)}
                                onExplain={() => explain(file)}
                                onAttach={() => sendSelection(file, "", false)}
                                onCopy={() => void copySelectedLines(undefined, true)}
                                onApplyPatch={(patch, target, toastTitle, undoTarget) =>
                                  void applyPartialPatch(file, patch, target, toastTitle, undoTarget)
                                }
                                busy={mutating}
                                onMarks={(marks) => updateMinimapMarks(file.path, marks)}
                                forced={!!forcedFiles[file.path]}
                                onForce={() => setForcedFiles(file.path, true)}
                                svgPreview={!!svgPreviews[file.path]}
                                draft={draft}
                                setDraft={setDraft}
                                savedGaps={{
                                  get: () => gapStates.get(file.path),
                                  set: (state) => gapStates.set(file.path, state),
                                }}
                                savedChunks={() => {
                                  const key = `${file.path}\n${Math.round(panelWidth())}`
                                  let heights = chunkMemory.get(key)
                                  if (!heights) {
                                    heights = new Map()
                                    putLru(chunkMemory, key, heights, CHUNK_MEMORY_MAX)
                                  }
                                  return heights
                                }}
                                anchor={{
                                  set: (anchor) => {
                                    lineAnchors.set(file.path, anchor)
                                    placeSoon()
                                  },
                                  unset: (anchor) => {
                                    if (lineAnchors.get(file.path) === anchor) lineAnchors.delete(file.path)
                                  },
                                  changed: placeSoon,
                                  jump: (line, within) =>
                                    scrollToSpot(
                                      {
                                        path: file.path,
                                        offset: 0,
                                        top: untrack(() => sectionOffset(file.path)) ?? 0,
                                        line,
                                        lineOffset: within,
                                      },
                                      true,
                                    ),
                                }}
                                estimatedHeight={bodyEstimate(file)}
                              />
                            </Show>
                          </div>
                        )
                      }}
                    </For>
                    <Show when={sectionWindow().bottom > 0}>
                      <div
                        class="wcp-file-spacer"
                        style={{ height: `${sectionWindow().bottom}px` }}
                        aria-hidden="true"
                      />
                    </Show>
                  </Show>
                </section>
                <Show when={listed().length > 0}>
                  <div class="wcp-minimap-wrap">
                    <canvas
                      ref={setMinimapCanvas}
                      class="wcp-minimap"
                      aria-label={ctx.t("changes.minimap")}
                      onPointerDown={(event) => {
                        if (event.button !== 0) return
                        event.currentTarget.setPointerCapture(event.pointerId)
                        scrollFromMinimap(event.clientY)
                      }}
                      onPointerMove={(event) => {
                        if ((event.buttons & 1) === 0) return
                        scrollFromMinimap(event.clientY)
                      }}
                    />
                    <Show when={minimapThumb()}>
                      {(thumb) => <div class="wcp-minimap-thumb" style={thumb()} aria-hidden="true" />}
                    </Show>
                  </div>
                </Show>
                <Show when={!treeShown() && !readOnly()}>
                  <div class="wcp-commit-dock" ref={observeDock}>
                    <CommitBox place="dock" />
                  </div>
                </Show>
              </div>
              <aside
                class="wcp-tree"
                hidden={!treeShown()}
                style={deps.fileList.width() ? { width: `${deps.fileList.width()}px`, "max-width": "none" } : undefined}
              >
                <div
                  class="wcp-resize"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={ctx.t("changes.resize")}
                  title={ctx.t("changes.resize")}
                  onPointerDown={startResize}
                  onDblClick={() => deps.fileList.setWidth(0)}
                />
                <div class="wcp-search">
                  <ui.TextInput
                    type="search"
                    label={ctx.t("changes.search")}
                    placeholder={ctx.t("changes.search")}
                    value={query()}
                    onInput={setQuery}
                  />
                  <div class="wcp-filter">
                    <ui.Tooltip value={ctx.t("changes.filter")}>
                      <span class="wcp-filter-trigger" data-active={hasFilter() ? "" : undefined}>
                        <ui.IconButton
                          icon={deps.icons.filter}
                          size="small"
                          variant="ghost-muted"
                          pressed={filterOpen() || hasFilter()}
                          label={ctx.t("changes.filter")}
                          onClick={() => setFilterOpen((open) => !open)}
                        />
                      </span>
                    </ui.Tooltip>
                    <Show when={filterOpen()}>
                      <div class="wcp-filter-menu" role="menu" aria-label={ctx.t("changes.filter")}>
                        <div class="wcp-filter-head">
                          <span>{ctx.t("changes.filterShow")}</span>
                          <Show when={hasFilter()}>
                            <button type="button" class="wcp-filter-reset" onClick={resetFilters}>
                              {ctx.t("changes.filterReset")}
                            </button>
                          </Show>
                        </div>
                        {(["deleted", "tests", "generated"] as const).map((key) => (
                          <button
                            type="button"
                            role="menuitemcheckbox"
                            aria-checked={filters[key]}
                            class="wcp-filter-row"
                            disabled={filterCounts()[key] === 0}
                            onClick={() => setFilters(key, !filters[key])}
                          >
                            <span class="wcp-filter-label">{ctx.t(`changes.filter.${key}`)}</span>
                            <Show when={filterCounts()[key] > 0}>
                              <span class="wcp-filter-count">{filterCounts()[key]}</span>
                            </Show>
                            <span class="wcp-check" data-checked={filters[key] ? "" : undefined} aria-hidden="true" />
                          </button>
                        ))}
                      </div>
                    </Show>
                  </div>
                </div>
                <div class="wcp-row wcp-all">
                  <Show when={!readOnly()}>
                    <Checkbox
                      state={stageStateOf(visibleFiles())}
                      label={ctx.t("changes.stageAll")}
                      onToggle={() => toggle(visibleFiles())}
                    />
                  </Show>
                  <span class="wcp-name">
                    {visibleFiles().length !== modeFiles().length
                      ? ctx.t("changes.filesFiltered", { shown: visibleFiles().length, total: modeFiles().length })
                      : ctx.plural("changes.filesChanged", visibleFiles().length)}
                  </span>
                  <span class="wcp-spacer" />
                  <Show when={canRevert(visibleFiles())}>
                    <span class="wcp-row-revert">
                      <ui.Tooltip value={ctx.t("changes.revertAll")}>
                        <ui.IconButton
                          icon="arrow-undo-down"
                          size="small"
                          variant="ghost-muted"
                          label={ctx.t("changes.revertAll")}
                          onClick={() => void revert(visibleFiles())}
                        />
                      </ui.Tooltip>
                    </span>
                  </Show>
                </div>
                <div class="wcp-list" ref={setTreeList}>
                  <div style={{ "padding-top": `${treeWindow().top}px`, "padding-bottom": `${treeWindow().bottom}px` }}>
                    <For each={visibleTreeRows()}>
                      {(row) =>
                        row.kind === "dir" ? (
                          <DirRow node={row.node} depth={row.depth} />
                        ) : (
                          <FileRow file={row.file} depth={row.depth} sep={row.sep} />
                        )
                      }
                    </For>
                  </div>
                </div>
                <Show when={!readOnly()}>
                  <CommitBox place="list" />
                </Show>
              </aside>
            </div>
          </Show>
        </Show>
      </div>
    )
  }
  const { ImageCompare, LfsBadge } = createImageCompare({ ctx })
  const DiffBody = createDiffBody({ ctx, deps, ImageCompare, LfsBadge, read, ui })

  return { View, panelKey }
}
