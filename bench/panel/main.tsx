import { createSignal, splitProps, type JSX } from "solid-js"
import { render } from "solid-js/web"
import { createChangesPanel } from "../../src/changes-panel"
import "../../src/changes.css"

type Listener = (event: { data: { directory: string } }) => void
const listeners = new Set<Listener>()
const rpcTimes: { method: string; ms: number; server: number; bytes: number }[] = []

const rpc = new Proxy<Record<string, unknown>>(
  {
    events: {
      on: (_name: string, listener: Listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
  },
  {
    get(target, method: string) {
      if (method in target) return target[method]
      return async (input: unknown) => {
        const started = performance.now()
        const response = await fetch(`/rpc/${method}`, { method: "POST", body: JSON.stringify(input ?? {}) })
        const text = await response.text()
        const result = JSON.parse(text)
        rpcTimes.push({
          method,
          ms: performance.now() - started,
          server: Number(response.headers.get("x-server-ms")),
          bytes: text.length,
        })
        if (!response.ok) throw new Error(result.error)
        return result
      }
    },
  },
)

// Stand-ins for the host's components, with roughly the per-instance work of a real one: a signal and listeners.
const Icon = (props: { name: string; size?: string; class?: string }) => (
  <svg class={props.class} width="16" height="16" data-icon={props.name} aria-hidden="true">
    <rect width="16" height="16" fill="currentColor" opacity="0.2" />
  </svg>
)
const IconButton = (props: { icon: string; label?: string; onClick?: () => void; class?: string }) => (
  <button type="button" class={props.class} aria-label={props.label} onClick={() => props.onClick?.()}>
    <Icon name={props.icon} />
  </button>
)
const Tooltip = (props: { value: JSX.Element; children: JSX.Element }) => {
  const [open, setOpen] = createSignal(false)
  return (
    <span
      data-tooltip={open() ? "" : undefined}
      onPointerEnter={() => setOpen(true)}
      onPointerLeave={() => setOpen(false)}
    >
      {props.children}
    </span>
  )
}
const Button = (props: { children?: JSX.Element; onClick?: () => void; class?: string; disabled?: boolean }) => {
  const [local, rest] = splitProps(props, ["children"])
  return (
    <button type="button" class={rest.class} disabled={rest.disabled} onClick={() => rest.onClick?.()}>
      {local.children}
    </button>
  )
}
const TextInput = (props: { value?: string; placeholder?: string; onInput?: (value: string) => void }) => (
  <input
    type="search"
    data-bench="search"
    value={props.value ?? ""}
    placeholder={props.placeholder}
    onInput={(event) => props.onInput?.(event.currentTarget.value)}
  />
)

const session = { id: "ses_bench", directory: "/bench" }
const t = (key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${Object.values(vars).join(" ")}` : key)

const ctx = {
  id: "opencode-worktree-sidebar",
  ui: { Icon, IconButton, Tooltip, Button, TextInput },
  t,
  plural: (key: string, count: number) => `${count} ${key}`,
  toast: { show: () => {} },
  dialogs: { confirm: async () => true },
  system: { copy: async () => {} },
  desktop: { os: "macos" },
  sessions: { current: () => session },
  screen: { current: () => undefined },
  layout: { state: () => "visible", side: { width: () => 1400, resize: () => {} } },
  appearance: { font: () => "ui-monospace, monospace" },
}

const params = new URLSearchParams(location.search)
const [layout, setLayout] = createSignal<"unified" | "split">(params.get("layout") === "split" ? "split" : "unified")
const [wrap, setWrap] = createSignal(params.get("wrap") === "1")
const [ignoreWhitespace, setIgnoreWhitespace] = createSignal(false)
const [contextLines, setContextLines] = createSignal(3)
const [imageMode, setImageMode] = createSignal<"side" | "swipe" | "onion">("side")
const [filesShown, setFilesShown] = createSignal(params.get("tree") !== "0")
const [treeWidth, setTreeWidth] = createSignal(0)
const [commitOpen, setCommitOpen] = createSignal(false)
const savedMode = params.get("mode") ?? "all"

const panel = createChangesPanel(
  ctx as never,
  {
    rpc: () => rpc as never,
    switchBranch: () => {},
    changed: () => {},
    icons: {
      expand: "expand",
      collapse: "collapse",
      commit: "commit",
      contextLess: "less",
      contextMore: "more",
      contextAll: "all",
      filter: "filter",
      split: "split",
      pr: "pr",
    } as never,
    fileList: { shown: filesShown, set: setFilesShown, width: treeWidth, setWidth: setTreeWidth },
    prefs: {
      layout,
      setLayout,
      wrap,
      setWrap,
      ignoreWhitespace,
      setIgnoreWhitespace,
      contextLines,
      setContextLines,
      imageMode,
      setImageMode,
      commitOpen,
      setCommitOpen,
    },
    prompt: () => "",
    commitInstructions: () => undefined,
    view: { get: () => ({ mode: savedMode as never }), set: () => {} },
    scrollSpots: { get: () => undefined, set: () => {} },
    snapshot: () => undefined,
    fixFailure: () => {},
  } as never,
)

const longTasks: { start: number; duration: number }[] = []
new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) longTasks.push({ start: entry.startTime, duration: entry.duration })
}).observe({ type: "longtask", buffered: true })

const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve))
const channel = new MessageChannel()
const frameWork = () =>
  new Promise<number>((resolve) => {
    // Scheduled before the panel's own frame callbacks, which run after this one in the same frame.
    requestAnimationFrame((start) => {
      channel.port1.onmessage = () => resolve(performance.now() - start)
      channel.port2.postMessage(0)
    })
  })
const idle = async (quietMs = 400, maxMs = 60_000) => {
  const started = performance.now()
  let last = performance.now()
  let seen = longTasks.length
  while (performance.now() - started < maxMs) {
    await frame()
    if (longTasks.length !== seen) {
      seen = longTasks.length
      last = performance.now()
    }
    if (performance.now() - last > quietMs) break
  }
}
const scroller = () => document.querySelector<HTMLElement>(".wcp-diff")!
const tasksSince = (since: number) => {
  const tasks = longTasks.filter((task) => task.start >= since)
  return {
    longTasks: tasks.length,
    longTaskMs: Math.round(tasks.reduce((sum, task) => sum + task.duration, 0)),
    worstTaskMs: Math.round(Math.max(0, ...tasks.map((task) => task.duration))),
  }
}
const domStats = () => ({
  nodes: document.getElementsByTagName("*").length,
  diffSections: document.querySelectorAll(".wcp-diff > .wcp-file, .wcp-diff .wcp-file-head").length,
  treeRows: document.querySelectorAll(".wcp-list .wcp-row").length,
  diffRows: document.querySelectorAll(".wcp-lines > :not(.wcp-vspacer)").length,
  heapMB: Math.round(
    ((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0) / 1e6,
  ),
})

// Experiment flags: ?css=<rules> injects extra CSS before mounting.
if (params.get("css")) {
  const style = document.createElement("style")
  style.textContent = params.get("css")!
  document.head.append(style)
}

const mountStart = performance.now()
render(() => <panel.View sessionID={session.id} directory={session.directory} />, document.getElementById("root")!)

const bench = {
  rpcTimes,
  longTasks,
  domStats,
  // Time from mount until the file list has rendered and the main thread has gone quiet.
  async mount() {
    while (!document.querySelector(".wcp-list .wcp-file")) await frame()
    const listed = performance.now() - mountStart
    await idle()
    return {
      listedMs: Math.round(listed),
      settledMs: Math.round(performance.now() - mountStart - 400),
      ...tasksSince(0),
      ...domStats(),
    }
  },
  // Scrolls the diff column by `step` px per frame and reports frame timing.
  async scroll(frames = 120, step = 600) {
    const root = scroller()
    const since = performance.now()
    // Per step: from the frame callback to the next task, which covers the frame's callbacks, style, layout and
    // paint; frame rate itself is unreliable in a throttled or hidden tab.
    const busy: number[] = []
    await frame()
    for (let i = 0; i < frames; i++) {
      root.scrollTop += step
      busy.push(await frameWork())
    }
    busy.sort((a, b) => a - b)
    const result = {
      meanStepMs: Math.round(busy.reduce((a, b) => a + b, 0) / busy.length),
      p95StepMs: Math.round(busy[Math.floor(busy.length * 0.95)]),
      maxStepMs: Math.round(busy[busy.length - 1]),
      stepsOver16: busy.filter((value) => value > 16).length,
      ...tasksSince(since),
    }
    await idle()
    return { ...result, ...domStats() }
  },
  // Jumps to an absolute scroll position and waits until it settles.
  async jump(ratio: number) {
    const root = scroller()
    const since = performance.now()
    root.scrollTop = root.scrollHeight * ratio
    await idle()
    return { ...tasksSince(since), ...domStats() }
  },
  // A refresh like the 5-second poll or a "changed" event.
  async refresh() {
    const since = performance.now()
    const before = rpcTimes.length
    for (const listener of listeners) listener({ data: { directory: session.directory } })
    while (rpcTimes.slice(before).every((entry) => entry.method !== "gitChanges")) await frame()
    await idle()
    const call = rpcTimes.slice(before).find((entry) => entry.method === "gitChanges")!
    return {
      rpcMs: Math.round(call.ms),
      serverMs: call.server,
      kb: Math.round(call.bytes / 1024),
      ...tasksSince(since),
    }
  },
  async search(text: string) {
    const input = document.querySelector<HTMLInputElement>('[data-bench="search"]')!
    const since = performance.now()
    for (let i = 1; i <= text.length; i++) {
      input.value = text.slice(0, i)
      input.dispatchEvent(new InputEvent("input", { bubbles: true }))
      await frame()
    }
    await idle()
    return { ...tasksSince(since), ...domStats() }
  },
  async layout(next: "unified" | "split") {
    const since = performance.now()
    setLayout(next)
    await idle()
    return { ...tasksSince(since), ...domStats() }
  },
  // Clicks a file row in the tree and waits for the reveal to settle.
  async reveal(nth: number) {
    const rows = document.querySelectorAll<HTMLElement>(".wcp-list .wcp-file")
    const since = performance.now()
    rows[Math.min(nth, rows.length - 1)]?.click()
    await idle(600)
    return { ...tasksSince(since), ...domStats() }
  },
  // With the file list hidden: opens the files menu, types a search, and closes it.
  async filesMenu(text = "checkout") {
    const button = document.querySelector<HTMLElement>(".wcp-files-button")!
    let since = performance.now()
    button.click()
    while (!document.querySelector(".wcp-files-search")) await frame()
    await idle()
    const open = {
      ...tasksSince(since),
      ...domStats(),
      rows: document.querySelectorAll(".wcp-files-list .wcp-row").length,
    }
    const input = document.querySelector<HTMLInputElement>(".wcp-files-search")!
    since = performance.now()
    for (let i = 1; i <= text.length; i++) {
      input.value = text.slice(0, i)
      input.dispatchEvent(new InputEvent("input", { bubbles: true }))
      await frame()
    }
    await idle()
    const search = { ...tasksSince(since), rows: document.querySelectorAll(".wcp-files-list .wcp-row").length }
    input.value = ""
    input.dispatchEvent(new InputEvent("input", { bubbles: true }))
    await idle()
    button.click()
    await idle()
    return { open, search }
  },
  // Clicks "Show diff" on the first file that starts as a summary, and waits until its diff has rendered.
  async showDiff() {
    const button = [...document.querySelectorAll<HTMLElement>(".wcp-diff .wcp-empty-action")].find(
      (element) => element.textContent === "changes.showDiff",
    )
    if (!button) return { missing: true }
    const section = button.closest<HTMLElement>(".wcp-file")!
    const since = performance.now()
    button.click()
    while (!section.querySelector(".wcp-lines")) await frame()
    const shownMs = Math.round(performance.now() - since)
    await idle(800)
    return { shownMs, ...tasksSince(since), ...domStats() }
  },
  // Switches the working-copy mode through the mode menu (0 unstaged, 1 staged, 2 all).
  async mode(index: number) {
    document.querySelector<HTMLElement>(".wcp-mode-button")!.click()
    while (!document.querySelector(".wcp-mode-option")) await frame()
    const since = performance.now()
    document.querySelectorAll<HTMLElement>(".wcp-mode-option")[index].click()
    await idle()
    return { ...tasksSince(since), ...domStats() }
  },
  // Presses Collapse all (or Expand all).
  async toggleAll() {
    const button = document.querySelector<HTMLElement>(
      '[aria-label="changes.collapseAll"], [aria-label="changes.expandAll"]',
    )!
    const since = performance.now()
    button.click()
    await idle()
    return { ...tasksSince(since), ...domStats() }
  },
  // Toggles staging for the whole change from the file list header.
  async stageAll() {
    const box = document.querySelector<HTMLElement>(".wcp-tree .wcp-check")!
    const since = performance.now()
    box.click()
    await idle(1500)
    return { ...tasksSince(since), ...domStats() }
  },
  // The whole suite; results land in `bench.result` so callers can poll without long-running evaluations.
  result: undefined as unknown,
  async suite() {
    const out: Record<string, unknown> = {}
    out.mount = await bench.mount()
    out.refresh = await bench.refresh()
    out.scrollFast = await bench.scroll(60, 600)
    out.scrollSlow = await bench.scroll(60, 150)
    out.jumpMid = await bench.jump(0.5)
    out.scrollMid = await bench.scroll(30, 600)
    out.reveal = await bench.reveal(4000)
    out.search = await bench.search("checkout")
    out.split = await bench.layout("split")
    out.refreshAfter = await bench.refresh()
    out.modeUnstaged = await bench.mode(0)
    out.modeAll = await bench.mode(2)
    out.collapseAll = await bench.toggleAll()
    out.expandAll = await bench.toggleAll()
    out.stageAll = await bench.stageAll()
    bench.result = out
    return out
  },
}
Object.assign(window, { bench })
