import type { ReviewThread } from "../../src/rpc/github-types"
export function threadText(thread: ReviewThread): string
export function handles(pr: { repo: string; number: number }, thread: ReviewThread): string
export function alertMarker(text: string): { kind: string; length: number } | undefined
export function githubRefs(text: string, repo: string): { start: number; end: number; url: string; text: string }[]
export function splitSuggestions(
  text: string,
): ({ kind: "markdown"; text: string } | { kind: "suggestion"; lines: string[] })[]
export function suggestionTarget(thread: ReviewThread): { start: number; lines: string[]; atHead: boolean } | undefined
export function parseHunkTail(text: string): { kind: "add" | "del" | "ctx"; num?: number; text: string }[]
export { taskMarks } from "../../src/task-list"
export { badgeOf } from "../../src/pr-panel/file-badges"
export { formatDuration } from "../../src/pr-panel/format"
export { relative } from "../../src/pr-panel/format"
export { firstLine } from "../../src/pr-panel/first-line"
