import type { Context } from "@opencode/plugin/gui"
import type { Accessor, Setter } from "solid-js"
import { batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import { createStore, reconcile } from "solid-js/store"
import { getLru, putLru } from "../../lru"
import type { Lane } from "../../requests"
import type { BranchCommits, ChangedFile, PrFetch } from "../../rpc/git-types"
import type { BranchPullRequest, PrFilePatches } from "../../rpc/github-types"
import {
  CHANGES_CACHE_SHOWN_MS,
  changesCache,
  commitDrafts,
  commitReads,
  prFetchReads,
  commitsCache,
  DIR_CACHE_MAX,
  dropMissingImages,
  rangeFilesCache,
  REMOTE_CACHE_MAX,
  remoteCache,
  storeCopy,
} from "../caches"
import type { ChangesPanelDeps } from "../deps"
import { POLL_BACKOFF, POLL_MS } from "../layout"
import { type PrRef, prRefKey } from "../pr-ref"
import type { MinimapMark } from "../rows"
import type { createLineSelect } from "./line-select"
import type { createMinimap } from "./minimap"

const RANGE_RETRY_MS = 2_000

export type LoadingDeps = {
  bumpFiles: () => number
  changes: { loaded: boolean; branch?: string; files: ChangedFile[]; total: number }
  chunkMemory: ReturnType<typeof createLineSelect>["chunkMemory"]
  commits: Accessor<BranchCommits | undefined>
  commitView: Accessor<string | undefined>
  ctx: Context
  deps: ChangesPanelDeps
  gapStates: ReturnType<typeof createLineSelect>["gapStates"]
  lastWorking: () => number
  minimapMarks: Map<string, MinimapMark[]>
  preview: Accessor<BranchPullRequest | undefined>
  prKey: string | undefined
  props: {
    sessionID: string
    directory: string
    pr?: PrRef
    remote?: boolean
    offer?: { folder: string; use: () => void }
  }
  range: Accessor<{ from: string; to: string } | undefined>
  rangeError: Accessor<{ key: string; text: string } | undefined>
  rangeFiles: { key?: string; view?: string; files: ChangedFile[]; total: number }
  rangeKey: () => string | undefined
  rangeView: () => string
  read: <T>(lane: Lane, label: string, task: () => Promise<T>, signal?: AbortSignal) => Promise<T>
  remote: () => boolean
  setChanges: SetStoreFunction<{ loaded: boolean; branch?: string; files: ChangedFile[]; total: number }>
  setCommitMsg: Setter<string>
  setCommits: Setter<BranchCommits | undefined>
  setCommitView: Setter<string | undefined>
  setError: Setter<string | undefined>
  setForcedFiles: SetStoreFunction<Partial<Record<string, boolean>>>
  setMinimapVer: ReturnType<typeof createMinimap>["setMinimapVer"]
  setPreviewStatus: Setter<{ fetching: true } | { error: string } | undefined>
  setRangeError: Setter<{ key: string; text: string } | undefined>
  setRangeFiles: SetStoreFunction<{ key?: string; view?: string; files: ChangedFile[]; total: number }>
  setSelected: Setter<string | undefined>
  setSvgPreviews: SetStoreFunction<Partial<Record<string, boolean>>>
  spotKey: () => string
  turnView: Accessor<boolean>
  visible: () => boolean
}

export function createLoading(input: LoadingDeps) {
  const {
    bumpFiles,
    changes,
    chunkMemory,
    commits,
    commitView,
    ctx,
    deps,
    gapStates,
    lastWorking,
    minimapMarks,
    preview,
    prKey,
    props,
    range,
    rangeError,
    rangeFiles,
    rangeKey,
    rangeView,
    read,
    remote,
    setChanges,
    setCommitMsg,
    setCommits,
    setCommitView,
    setError,
    setForcedFiles,
    setMinimapVer,
    setPreviewStatus,
    setRangeError,
    setRangeFiles,
    setSelected,
    setSvgPreviews,
    spotKey,
    turnView,
    visible,
  } = input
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
      const result = await read(background ? "background" : "interactive", "gitChanges", () =>
        rpc.gitChanges({
          directory,
          ...(shown?.changes.version ? { since: shown.changes.version } : {}),
        }),
      )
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
  let startedFor: number | undefined
  // A poll begun before a sidebar click can still return a previous session's list.
  // Only share a read that started with this particular working request.
  const loadWorking = (seq: number) => {
    // On a same-folder route the working effect can run before the folder
    // effect. Do not let that later effect restore the list we just hid.
    changesCache.delete(props.directory)
    return running && startedFor === seq ? running : startLoad()
  }
  let rerun: Promise<void> | undefined
  let lastLoadMs = 0
  const startLoad = (background = false) => {
    const target = untrack(() => deps.workingTarget?.())
    startedFor = target?.sessionID === untrack(() => props.sessionID) ? target.seq : undefined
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
      const fetchRequest = {
        directory,
        repo: pr.repo,
        number: pr.number,
        ...(pr.headSha ? { headSha: pr.headSha } : {}),
        ...(pr.base ? { base: pr.base } : {}),
        ...(pr.baseSha ? { baseSha: pr.baseSha } : {}),
      }
      const fetched = await prFetchReads
        .run(
          `gitFetchPr\n${JSON.stringify(fetchRequest)}`,
          () => read(lane, "gitFetchPr", () => rpc.gitFetchPr(fetchRequest)),
          {
            fresh,
          },
        )
        .catch((cause: unknown): PrFetch => ({ ok: false, reason: "error", output: String(cause) }))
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
    const request = {
      directory,
      ...(base ? { base } : {}),
      ...(baseSha ? { baseSha } : {}),
      ...(head ? { head } : {}),
    }
    const result = await commitReads
      .run(`gitCommits\n${JSON.stringify(request)}`, () => read(lane, "gitCommits", () => rpc.gitCommits(request)), {
        fresh,
      })
      .catch(() => undefined)
    if (current !== commitsGeneration) return
    if (!result) {
      if (pr) setPreviewStatus({ error: ctx.t("changes.previewFailed", { number: pr.number }) })
      return
    }
    // Under the head the commits were measured to, which differs from the details' after a force push replaced it.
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
  // A failed read stays failed until its error is cleared, by Refresh or by looking at something else. With an older
  // list still up, the diffs below it are already the newer ones, so that read is tried once more by itself.
  let retriedRange: string | undefined
  let rangeTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(rangeTimer))
  createEffect(() => {
    const target = range()
    const key = rangeKey()
    const failed = rangeError()
    if (failed && failed.key === key) return
    if (failed) setRangeError(undefined)
    if (!target || !key || rangeFiles.key === key) return
    const show = (shown: { files: ChangedFile[]; total: number }) =>
      batch(() => {
        setRangeFiles("files", reconcile(storeCopy(shown.files), { key: "path" }))
        setRangeFiles({ key, view: untrack(rangeView), total: shown.total })
        bumpFiles()
      })
    const cached = getLru(rangeFilesCache, key)
    // The embedded host authorizes paths against a fresh list for this binding.
    if (cached && !deps.inspectOnly && !deps.embedded) return show(cached)
    const rpc = deps.rpc()
    if (!rpc) return
    let cancelled = false
    onCleanup(() => (cancelled = true))
    const directory = props.directory
    read("interactive", "gitRangeFiles", () => rpc.gitRangeFiles({ directory, ...target }))
      .then((result) => {
        if (cancelled) return
        const fetched = result
        putLru(rangeFilesCache, key, fetched, DIR_CACHE_MAX)
        show(fetched)
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setRangeError({ key, text: cause instanceof Error ? cause.message : String(cause) })
        if (retriedRange === key || !untrack(rangeShown)) return
        retriedRange = key
        clearTimeout(rangeTimer)
        rangeTimer = setTimeout(() => setRangeError((now) => (now?.key === key ? undefined : now)), RANGE_RETRY_MS)
      })
  })
  const [refreshes, setRefreshes] = createSignal(0)
  const retryFailed = () =>
    batch(() => {
      setRangeError(undefined)
      dropMissingImages()
      setRefreshes((n) => n + 1)
    })
  const [turnFiles, setTurnFiles] = createStore<{ loaded: boolean; files: ChangedFile[] }>({
    loaded: false,
    files: [],
  })
  const [turnPatches, setTurnPatches] = createSignal<Record<string, string>>({})
  let turnGeneration = 0
  let turnSession: string | undefined
  const loadTurn = async () => {
    const source = deps.lastTurn
    if (!source) return
    const current = ++turnGeneration
    const { sessionID } = props
    if (turnSession !== sessionID) {
      turnSession = sessionID
      batch(() => {
        setTurnPatches({})
        setTurnFiles({ loaded: false, files: [] })
        if (turnView()) setError(undefined)
        bumpFiles()
      })
    }
    try {
      const list = await source.load(sessionID)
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
    const key = rangeKey()
    return !!key && rangeFiles.key === key
  }
  // A new commit on the branch moves "all commits" to a new range; its files stay up until the new ones arrive
  // rather than the panel blanking to "Loading". Picking another commit or folder still waits for its own.
  const rangeShown = () => rangeLoaded() || (!!rangeFiles.key && !!commitView() && rangeFiles.view === rangeView())

  // A working request waits for git rather than showing the cached list, which may not match the count clicked.
  const workingPending = () => {
    const req = untrack(() => deps.workingTarget?.())
    return !!req && req.sessionID === untrack(() => props.sessionID) && req.seq !== lastWorking()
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
  const poll = async () => {
    if (!document.hidden && visible() && !deps.indexActivity?.pending()) await load(true)
    if (polling) schedulePoll()
  }
  const schedulePoll = () => {
    pollTimer = setTimeout(() => void poll(), Math.max(POLL_MS, lastLoadMs * POLL_BACKOFF))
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
        if (event.data.directory !== props.directory || deps.indexActivity?.pending()) return
        if (untrack(visible)) void load()
        else changesStale = true
      }),
    )
  })
  return {
    commitBase,
    loadWorking,
    load,
    loadCommits,
    loadTurn,
    prBaseSha,
    pullRequest,
    rangeLoaded,
    rangeShown,
    refreshes,
    remoteFiles,
    remotePatches,
    retryFailed,
    turnFiles,
    turnPatches,
  }
}
