import { getLru, putLru } from "../../lru"
import type { Context } from "@opencode/plugin/gui"
import type { Accessor, JSX, Setter } from "solid-js"
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { imageMime, isRasterImagePath } from "../../image-types"
import type { Lane } from "../../requests"
import type { FileDiff, FileImage } from "../../rpc/git-types"
import { DIFF_CACHE_MAX, diffCache, imageCache, putImage, sameDiff } from "../caches"
import type { ChangesPanelDeps } from "../deps"
import type { DiffBodyProps } from "../diff-body-props"
import { scheduleDiffFetch, scheduleImageFetch } from "../fetch-queue"
import type { ImageMode } from "../modes"

export type ImageViewDeps = {
  cacheKey: () => string
  ctx: Context
  deps: ChangesPanelDeps
  diff: Accessor<FileDiff | undefined>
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
  showImage: Accessor<boolean>
}

export function createImageView(input: ImageViewDeps) {
  const { cacheKey, ctx, deps, diff, gated, ImageCompare, imageKey, near, props, read, setDiff, setFailed, showImage } =
    input
  // The last image shown stays up, dimmed, while a newer version loads, rather than flashing to "Loading…".
  const [image, setImage] = createSignal<{ key: string; value: FileImage }>()
  const [imageFailed, setImageFailed] = createSignal<string>()
  const imageStale = () => {
    const shown = image()
    return !!shown && shown.key !== imageKey()
  }
  createEffect(() => {
    if (!showImage()) return
    const key = imageKey()
    const cached = getLru(imageCache, key)
    if (cached) setImage({ key, value: cached })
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
        const result = (await read(
          "interactive",
          "gitFileImage",
          () => rpc.gitFileImage(request),
          controller.signal,
        )) as FileImage
        if (isCancelled()) return
        putImage(key, result)
        setImage({ key, value: result })
      } catch (cause: unknown) {
        if (!isCancelled()) setImageFailed(cause instanceof Error ? cause.message : String(cause))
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
    const patch = props.patch
    if (props.noPatch) {
      setDiff((prev) => (prev?.tooLarge && !prev.patch ? prev : { patch: "", binary: false, tooLarge: true }))
      setFailed(undefined)
      return
    }
    if (patch !== undefined) {
      // A given patch (the agent's own snapshots) has no hunks for an image or binary file; label it rather than
      // showing an empty body.
      const binary =
        !/^@@/m.test(patch) && (isRasterImagePath(props.file.path) || /^Binary files (.* )?differ$/m.test(patch))
      const next: FileDiff = { patch: binary ? "" : patch, binary, tooLarge: false }
      setDiff((prev) => (prev && sameDiff(prev, next) ? prev : next))
      setFailed(undefined)
      return
    }
    const range = props.range
    const mode = props.mode
    const key = cacheKey()
    const cached = getLru(diffCache, key)
    if (cached) {
      setDiff((prev) => (prev && sameDiff(prev, cached) ? prev : cached))
      setFailed(undefined)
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
        const next = result as FileDiff
        putLru(diffCache, key, next, DIFF_CACHE_MAX)
        setDiff((prev) => (prev && sameDiff(prev, next) ? prev : next))
        setFailed(undefined)
      } catch (cause: unknown) {
        if (!isCancelled()) setFailed(cause instanceof Error ? cause.message : String(cause))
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
        fallback={<div class="wcp-empty wcp-image-placeholder">{ctx.t("changes.loading")}</div>}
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
  return imageView
}
