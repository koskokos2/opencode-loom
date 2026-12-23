export const POLL_MS = 5_000
export const POLL_BACKOFF = 4
export const MIN_TREE_WIDTH = 200
export const MIN_DIFF_WIDTH = 320
export const NARROW_WIDTH = 640
export const SPLIT_MIN_WIDTH = 560
// The least the branch button keeps before the toolbar folds more controls into its More menu.
export const BRANCH_MIN_WIDTH = 120
// Characters at the end of a branch name that stay visible when the name is cut short.
export const BRANCH_TAIL = 14
// Room the cut start of a branch name keeps for its "…".
export const BRANCH_ELLIPSIS_WIDTH = 14
// How old the PR's viewed states may get before coming back on screen re-reads them.
export const VIEWED_STALE_MS = 30_000
export const EXPAND_STEP = 20
export const CONTEXT_STEPS = [0, 1, 3, 6, 12, 25, 50] as const
// Virtualization & performance thresholds (mirroring OpenCode's review panel measurements).
export const LINE_HEIGHT = 22
export const GAP_HEIGHT = 28
export const SELBAR_HEIGHT = 42
export const VIRTUALIZE_THRESHOLD = 200
export const OVERSCAN_PX = 900
export const WRAP_CHUNK_SIZE = 60
export const WHOLE_FILE_HL_LIMIT = 800
export const WINDOW_HL_PAD = 40
// How far above such a window reading starts, to know the comment or string it opens in.
export const HL_LEAD_LINES = 2000
export const HL_LEAD_CHARS = 200_000
// What all the windows of one step may read above themselves together, so many far-apart edits don't stall a scroll.
export const HL_STEP_LEAD_LINES = 6_000
export const HL_STEP_LEAD_CHARS = 300_000
export const LARGE_DIFF_LINES = 1_000
export const LARGE_GENERATED_LINES = 300
export const SCROLL_HL_DEBOUNCE_MS = 40
export const FILE_HEAD_HEIGHT = 34
// Approximate body heights for file sections that haven't been on screen yet.
export const GATE_HEIGHT = 60
export const EMPTY_BODY_HEIGHT = 50
// Image previews take a fixed height, so a section's estimate holds before and after the images decode.
export const IMAGE_BODY_HEIGHT = 286
// Images no bigger than this on either side scale up to fit their frame.
export const SMALL_IMAGE_PX = 64
// Arrow keys pan a zoomed image this far; with Shift, further.
export const PAN_STEP_PX = 40
export const PAN_STEP_LARGE_PX = 200
export const PAN_KEYS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}
export const BODY_PADDING = 14
export const SECTION_OVERSCAN_PX = 1200
export const MINIMAP_REDRAW_MS = 150
export const TREE_ROW_HEIGHT = 28
export const TREE_OVERSCAN_PX = 400
export const MENU_GROUP_HEIGHT = 22
export const MIN_VIEWPORT_PX = 600
export const STICKY_SCOPE_HEIGHT = 24
export const FLASH_MS = 900
// Input that ends a glide to a jump's target.
export const SCROLL_INPUT_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const
export const MAX_WRITES_PER_FRAME = 20
export const CHUNK_MEMORY_MAX = 200
// A glide that hasn't reported its end by then is taken as finished.
export const GLIDE_MAX_MS = 1_000
