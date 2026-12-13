import type { DiffLine } from "../diff/parse"

export type LineSelection = { path: string; anchor: number; focus: number; lines: readonly DiffLine[] }
