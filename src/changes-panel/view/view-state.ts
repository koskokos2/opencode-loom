import type { Context } from "@opencode/plugin/gui"
import { batch, createEffect, createMemo, createSignal, on, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import type { BranchCommits, ChangedFile } from "../../rpc/git-types"
import type { ChangesPanelDeps } from "../deps"
import type { LineSelection } from "../line-selection"
import type { CommitView, DiffMode, WorkMode } from "../modes"
import { prChangesTabId, type PrRef, prRefKey } from "../pr-ref"

export type ViewStateDeps = {
  ctx: Context
  deps: ChangesPanelDeps
  panelKey: string
  props: {
    sessionID: string
    directory: string
    pr?: PrRef
    remote?: boolean
    offer?: { folder: string; use: () => void }
  }
}

export function createViewState(input: ViewStateDeps) {
  const { ctx, deps, panelKey, props } = input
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
  // Why a commit view's files couldn't be read. Polls of the working copy, which clear `error`, say nothing about it.
  const [rangeError, setRangeError] = createSignal<{ key: string; text: string }>()
  const previewError = () => {
    const status = previewStatus()
    if (preview() && status && "error" in status) return status.error
    const failed = rangeError()
    return failed && failed.key === rangeKey() ? failed.text : undefined
  }
  const mode = (): DiffMode => (turnView() ? "turn" : commitView() ? "range" : workMode())
  // Commit views and the agent turn show changes that can't be staged, discarded or committed from here.
  const readOnly = () => !!deps.inspectOnly || turnView() || !!commitView()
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
  const rangeKey = () => {
    const target = range()
    return target && `${props.directory}\n${target.from}\n${target.to}`
  }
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
  const [lineSelection, setLineSelection] = createSignal<LineSelection>()
  const [draggingPath, setDraggingPath] = createSignal<string>()
  const [commentOpen, setCommentOpen] = createSignal(false)
  const [draft, setDraft] = createStore<{ text: string; to: "agent" | "pr" }>({ text: "", to: "agent" })
  createEffect(() => {
    if (!commentOpen()) setDraft("text", "")
  })
  return {
    bumpFiles,
    changes,
    commentOpen,
    commits,
    commitView,
    draft,
    draggingPath,
    error,
    filesVersion,
    lineSelection,
    mode,
    preview,
    previewError,
    previewFetching,
    previewKey,
    prKey,
    range,
    rangeError,
    rangeFiles,
    rangeKey,
    rangeView,
    readOnly,
    remote,
    selected,
    setChanges,
    setCommentOpen,
    setCommits,
    setCommitView,
    setDraft,
    setDraggingPath,
    setError,
    setLineSelection,
    setPreviewStatus,
    setRangeError,
    setRangeFiles,
    setSelected,
    setTurnView,
    setWorkMode,
    turnView,
    visible,
    workMode,
  }
}
