import { createShared } from "../requests"
import type { BranchCommits, ChangedFile, Changes, FileDiff, FileImage, PrFetch } from "../rpc/git-types"
import type { PrFilePatches } from "../rpc/github-types"
import type { ViewedState } from "./modes"

const HIGHLIGHT_CACHE_MAX = 40
export const DIFF_CACHE_MAX = 80
export const DIR_CACHE_MAX = 30
// Base64 characters kept across sections, so scrolling back to an image doesn't fetch it again.
const IMAGE_CACHE_CHARS = 64 * 1024 * 1024

// Only refreshed while a panel for the folder is open, so `at` (when git last confirmed it) says how far behind it is.
export const changesCache = new Map<string, { changes: Changes; at: number }>()
// A list older than this isn't shown while the fresh one loads, as files may have changed a lot since.
export const CHANGES_CACHE_SHOWN_MS = 15 * 60_000
export const commitsCache = new Map<string, BranchCommits>()
export const rangeFilesCache = new Map<string, { files: ChangedFile[]; total: number }>()
// GitHub's files and patches of PRs without a local clone, by `owner/repo#number` in lower case.
export const remoteCache = new Map<string, PrFilePatches>()
export const REMOTE_CACHE_MAX = 10
export const diffCache = new Map<string, FileDiff>()
export const sameDiff = (a: FileDiff, b: FileDiff) =>
  a.patch === b.patch &&
  a.binary === b.binary &&
  a.tooLarge === b.tooLarge &&
  a.oldSize === b.oldSize &&
  a.newSize === b.newSize &&
  a.lfs === b.lfs

export const imageCache = new Map<string, FileImage>()
let imageCacheChars = 0
const imageChars = (image: FileImage) => (image.old?.data?.length ?? 0) + (image.new?.data?.length ?? 0)
export const missingLfs = (image: FileImage) => image.old?.reason === "lfsMissing" || image.new?.reason === "lfsMissing"
export const putImage = (key: string, image: FileImage) => {
  const previous = imageCache.get(key)
  if (previous) {
    imageCacheChars -= imageChars(previous)
    imageCache.delete(key)
  }
  imageCache.set(key, image)
  imageCacheChars += imageChars(image)
  for (const [oldest, value] of imageCache) {
    if (imageCacheChars <= IMAGE_CACHE_CHARS || oldest === key) break
    imageCache.delete(oldest)
    imageCacheChars -= imageChars(value)
  }
}
/** Forgets images whose LFS object wasn't downloaded, which may have been since, under the same key. */
export const dropMissingImages = () => {
  for (const [key, image] of imageCache) {
    if (!missingLfs(image)) continue
    imageCache.delete(key)
    imageCacheChars -= imageChars(image)
  }
}
export const commitDrafts = new Map<string, string>()
// A PR's viewed marks by `repo#number@head`, and which files each session collapsed by session and folder. The
// panel remounts when it's shown again, so both outlive it; otherwise a return would show every viewed file expanded
// and unmarked until GitHub answers again.
export const viewedMemory = new Map<string, { files: Record<string, ViewedState>; at: number }>()
export const collapsedMemory = new Map<string, Partial<Record<string, boolean>>>()
// Viewed files start collapsed once per session and PR head, as on GitHub; after that only your own toggles count.
export const viewedSeeded = new Set<string>()
// Panels showing the same PR head share one read of its viewed marks.
export type ViewedRead = { ok: boolean; files: Record<string, ViewedState>; writes: number }
export const viewedReads = createShared<ViewedRead>()
export const viewedWrites = new Map<string, Map<string, { state: ViewedState; at: number }>>()
// The same commit list or PR fetch asked for while it runs is shared.
export const commitReads = createShared<BranchCommits>()
export const prFetchReads = createShared<PrFetch>()

// A store adopts and later mutates the objects it is given, so cached results go in as copies; otherwise switching
// folders would rewrite another folder's cached files under its old version, which "unchanged" refreshes then keep.
export const storeCopy = (files: readonly ChangedFile[]) => files.map((file) => ({ ...file }))

export const dropDiffCache = (directory: string, paths: readonly string[]) => {
  const targets = new Set(paths.map((path) => `${directory}\n${path}\n`))
  for (const key of diffCache.keys()) {
    for (const prefix of targets) {
      if (key.startsWith(prefix)) {
        diffCache.delete(key)
        break
      }
    }
  }
}

type HighlightCacheEntry = { lines: Map<number, string>; blended: Map<number, string> }
const highlightCache = new Map<string, HighlightCacheEntry>()

// Every character counts: a patch edited in one place keeps its length, and a sampled hash would hand it the
// highlighting of its earlier version.
export const patchKey = (path: string, patch: string) => {
  let hash = 2166136261
  for (let i = 0; i < patch.length; i++) {
    hash ^= patch.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `${path}\n${patch.length}\n${hash >>> 0}`
}

export const getHighlightCache = (key: string): HighlightCacheEntry => {
  let entry = highlightCache.get(key)
  if (entry) {
    highlightCache.delete(key)
    highlightCache.set(key, entry)
    return entry
  }
  entry = { lines: new Map<number, string>(), blended: new Map<number, string>() }
  highlightCache.set(key, entry)
  if (highlightCache.size > HIGHLIGHT_CACHE_MAX) {
    const oldest = highlightCache.keys().next().value
    if (oldest !== undefined) highlightCache.delete(oldest)
  }
  return entry
}
