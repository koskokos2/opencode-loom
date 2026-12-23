import { LoadingText } from "../loading-text"
import { getLru, putLru } from "../../lru"
import type { Context } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { batch, createEffect, createSignal, on, onCleanup, Show, untrack } from "solid-js"
import { imageMime, isRasterImagePath } from "../../image-types"
import type { Lane } from "../../requests"
import type { FileDiff, FileImage } from "../../rpc/git-types"
import { DIFF_CACHE_MAX, diffCache, imageCache, missingLfs, putImage, sameDiff } from "../caches"
import type { ChangesPanelDeps } from "../deps"
import type { DiffBodyProps } from "../diff-body-props"
import { scheduleDiffFetch, scheduleImageFetch } from "../fetch-queue"
import type { ImageMode } from "../modes"

const RETRY_MS = 2_000

export type ImageViewDeps = {
  cacheKey: () => string
  comparison: () => string
  ctx: Context
  /** Whether the diff on screen is of what's compared now, though maybe of an earlier version. */
  isCurrent: () => boolean
  deps: ChangesPanelDeps
  diff: Accessor<FileDiff | undefined>
  failed: Accessor<string | undefined>
  gated: () => boolean
  ImageCompare: (props: {
    image: FileImage
    oldPath: string
    path: string
    lfs: boolean
    mode: ImageMode
    onMode: (mode: ImageMode) => void
  }) => JSX.Element
  imageKey: () => string
  near: Accessor<boolean>
  props: DiffBodyProps
  read: <T>(lane: Lane, label: string, task: () => Promise<T>, signal?: AbortSignal) => Promise<T>
  setDiff: Setter<FileDiff | undefined>
  setFailed: Setter<string | undefined>
  setShownFor: Setter<string | undefined>
  showImage: Accessor<boolean>
}

export function createImageView(input: ImageViewDeps) {
  const {
    cacheKey,
    comparison,
    ctx,
    isCurrent,
    deps,
    diff,
    failed,
    gated,
    ImageCompare,
    imageKey,
    near,
    props,
    read,
    setDiff,
    setFailed,
    setShownFor,
    showImage,
  } = input
  // The last image shown stays up, dimmed, while a newer version loads, rather than flashing to "Loading…".
  const [image, setImage] = createSignal<{ key: string; of: string; value: FileImage }>()
  const [imageFailed, setImageFailed] = createSignal<string>()
  const imageStale = () => {
    const shown = image()
    return !!shown && shown.key !== imageKey()
  }
  // A failed read waits for the person's Refresh, as retrying on every poll could go on forever.
  const [retries, setRetries] = createSignal(0)
  const retry = () => setRetries((n) => n + 1)
  /** Why a newer version of what's on screen couldn't be read. */
  const [outdated, setOutdated] = createSignal<string>()
  let retried: string | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(retryTimer))
  /** Keeps the version on screen and tries once more by itself. */
  const keepOutdated = (reason: string) => {
    setOutdated(reason)
    const key = cacheKey()
    if (retried === key) return
    retried = key
    clearTimeout(retryTimer)
    retryTimer = setTimeout(() => outdated() && cacheKey() === key && retry(), RETRY_MS)
  }
  const showDiff = (next: FileDiff) =>
    batch(() => {
      setDiff((prev) => (prev && sameDiff(prev, next) ? prev : next))
      setShownFor(untrack(comparison))
      setFailed(undefined)
      setOutdated(undefined)
    })
  createEffect(
    on(
      () => props.refreshes,
      () => {
        const shown = image()
        const missing = !!shown && missingLfs(shown.value)
        if (!failed() && !imageFailed() && !outdated() && !missing) return
        setFailed(undefined)
        retry()
      },
      { defer: true },
    ),
  )
  createEffect(() => {
    void retries()
    if (!showImage()) return
    const key = imageKey()
    const cached = getLru(imageCache, key)
    const of = untrack(comparison)
    if (cached) setImage({ key, of, value: cached })
    setImageFailed(undefined)
    const rpc = deps.rpc()
    const range = props.range
    const mode = props.mode
    if (cached || !rpc || !near() || mode === "turn" || (mode === "range" && !range)) return
    let cancelled = false
    // Read through a call: cleanup sets the flag while a fetch is awaited.
    const isCancelled = () => cancelled
    const controller = new AbortController()
    const unqueue = scheduleImageFetch(async () => {
      if (cancelled) return
      try {
        const request = {
          directory: props.directory,
          path: props.file.path,
          ...(props.file.oldPath ? { oldPath: props.file.oldPath } : {}),
          mode,
          untracked: props.file.unstaged === "?" && (mode === "unstaged" || mode === "all"),
          ...(mode === "range" && range ? range : {}),
        }
        const result = await read("interactive", "gitFileImage", () => rpc.gitFileImage(request), controller.signal)
        if (isCancelled()) return
        putImage(key, result)
        batch(() => {
          setImage({ key, of, value: result })
          setOutdated(undefined)
        })
      } catch (cause: unknown) {
        if (isCancelled()) return
        const reason = cause instanceof Error ? cause.message : String(cause)
        if (image()?.of === of) keepOutdated(reason)
        else setImageFailed(reason)
      }
    })
    onCleanup(() => {
      cancelled = true
      controller.abort()
      unqueue()
    })
  })

  // Reloads when the file, the mode, whitespace setting or its line counts change, so edits on disk show up without a click.
  createEffect(() => {
    void retries()
    const patch = props.patch
    if (props.noPatch) {
      showDiff({ patch: "", binary: false, tooLarge: true })
      return
    }
    if (patch !== undefined) {
      // A given patch (the agent's own snapshots) has no hunks for an image or binary file; label it rather than
      // showing an empty body.
      const binary =
        !/^@@/m.test(patch) && (isRasterImagePath(props.file.path) || /^Binary files (.* )?differ$/m.test(patch))
      const next: FileDiff = { patch: binary ? "" : patch, binary, tooLarge: false }
      showDiff(next)
      return
    }
    const range = props.range
    const mode = props.mode
    const key = cacheKey()
    const cached = getLru(diffCache, key)
    if (cached) {
      showDiff(cached)
      // Between two commits a file's diff never changes, so one already read is final.
      if (mode === "range") return
    }
    const rpc = deps.rpc()
    if (!rpc || !near() || gated() || props.svgPreview || mode === "turn" || (mode === "range" && !range)) return
    let cancelled = false
    // Read through a call: cleanup sets the flag while a fetch is awaited.
    const isCancelled = () => cancelled
    const controller = new AbortController()
    const unqueue = scheduleDiffFetch(async () => {
      if (cancelled) return
      try {
        const request = {
          directory: props.directory,
          path: props.file.path,
          ...(props.file.oldPath ? { oldPath: props.file.oldPath } : {}),
          mode,
          untracked: props.file.unstaged === "?" && (mode === "unstaged" || mode === "all"),
          ignoreWhitespace: props.ignoreWhitespace,
          ...(mode === "range" && range ? range : {}),
        }
        const result = await read("interactive", "gitFileDiff", () => rpc.gitFileDiff(request), controller.signal)
        if (isCancelled()) return
        const next = result
        putLru(diffCache, key, next, DIFF_CACHE_MAX)
        showDiff(next)
      } catch (cause: unknown) {
        if (isCancelled()) return
        const reason = cause instanceof Error ? cause.message : String(cause)
        if (diff() && isCurrent()) keepOutdated(reason)
        else setFailed(reason)
      }
    })
    onCleanup(() => {
      cancelled = true
      controller.abort()
      unqueue()
    })
  })
  const imageView = () => (
    <Show when={!imageFailed()} fallback={<div class="wcp-empty wcp-image-placeholder">{imageFailed()}</div>}>
      <Show
        when={image()?.value}
        fallback={
          <div class="wcp-empty wcp-empty-state wcp-image-placeholder">
            <LoadingText text={ctx.t("changes.loading")} />
          </div>
        }
      >
        {(value) => (
          <Show
            when={value().old || value().new}
            fallback={<div class="wcp-empty wcp-image-placeholder">{ctx.t("changes.imageUnreadable")}</div>}
          >
            <div class="wcp-image-wrap" data-stale={imageStale() ? "" : undefined}>
              <ImageCompare
                image={value()}
                oldPath={props.file.oldPath && imageMime(props.file.oldPath) ? props.file.oldPath : props.file.path}
                path={props.file.path}
                lfs={!!diff()?.lfs && !diff()?.lfsMove}
                mode={deps.prefs.imageMode()}
                onMode={deps.prefs.setImageMode}
              />
            </div>
          </Show>
        )}
      </Show>
    </Show>
  )
  return { imageView, outdated, retry }
}
