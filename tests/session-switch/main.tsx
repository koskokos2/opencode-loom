import { createSignal, Show, splitProps, type JSX } from "solid-js"
import { render } from "solid-js/web"
import { createChangesPanel, prChangesTabId, prRefKey, type PrRef, type ScrollSpot } from "../../src/changes-panel"
import "../../src/changes.css"
import { createScheduler } from "../../src/requests"
import "../../src/expand.css"
import { evictDiffs, type Condition } from "./conditions"

// ---------- Stand-in host ----------

const params = new URLSearchParams(location.search)
// Added to every RPC, to widen races between a switch and the loads it starts.
const latency = Number(params.get("latency") ?? 0)
// Conditions a scenario can set, as the real app varies them: extra time for each file's diff, the side region's width
// (the conversation takes the rest unless the panel is expanded), and the diff preferences.
const [diffLatency, setDiffLatency] = createSignal(0)
const [sideWidth, setSideWidth] = createSignal(900)
const [wrap, setWrap] = createSignal(false)
const [layoutPref, setLayoutPref] = createSignal<"unified" | "split">("unified")
const [filesShown, setFilesShown] = createSignal(true)
const [contextLines, setContextLines] = createSignal(3)
const [ignoreWhitespace, setIgnoreWhitespace] = createSignal(false)
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
// Moves the clock the panel reads ahead, so a scenario can leave a session for longer than it waits.
const realNow = Date.now.bind(Date)
let clockOffset = 0
Date.now = () => realNow() + clockOffset
// The panel's caches outlive a scenario, so each scenario starts from the latest time any scenario moved to rather than
// going back, which would leave cached entries dated in the future.
const aheadBy = (ms: number) => {
  clockOffset += ms
}

type Listener = (event: { data: { directory: string } }) => void
const listeners = new Set<Listener>()
type Call = { method: string; directory?: string; at: number }
const calls: Call[] = []
let inFlight = 0
// Extra time for one method's calls, and how many of its next calls fail, set by a scenario.
const methodLatency = new Map<string, number>()
const failNext = new Map<string, number>()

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
      return async (input: { directory?: string } | undefined) => {
        calls.push({ method, directory: input?.directory, at: performance.now() })
        inFlight++
        try {
          const extra = latency + (method === "gitFileDiff" ? diffLatency() : 0) + (methodLatency.get(method) ?? 0)
          if (extra) await wait(extra)
          const failing = failNext.get(method) ?? 0
          if (failing > 0) {
            failNext.set(method, failing - 1)
            throw new Error(`${method} failed for the test`)
          }
          const response = await fetch(`/rpc/${method}`, { method: "POST", body: JSON.stringify(input ?? {}) })
          const result = await response.json()
          if (!response.ok) throw new Error(result.error)
          return result
        } finally {
          inFlight--
        }
      }
    },
  },
)

const Icon = (props: { name: string; class?: string }) => (
  <svg class={props.class} width="16" height="16" data-icon={props.name} aria-hidden="true" />
)
const IconButton = (props: { icon: string; label?: string; onClick?: () => void; class?: string }) => (
  <button type="button" class={props.class} aria-label={props.label} onClick={() => props.onClick?.()}>
    <Icon name={props.icon} />
  </button>
)
const Tooltip = (props: { value: JSX.Element; children: JSX.Element }) => <span>{props.children}</span>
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
    value={props.value ?? ""}
    placeholder={props.placeholder}
    onInput={(event) => props.onInput?.(event.currentTarget.value)}
  />
)
const PolishField = (props: { value?: string }) => <textarea value={props.value ?? ""} />

type Session = { id: string; directory: string }
const fixture = (await (await fetch("/folders")).json()) as {
  folders: { main: string; other: string; pr: string }
  pr: { head: string; base: string }
  viewed: string[]
}
const folders = fixture.folders
const sessions = {
  A: { id: "ses_a", directory: folders.main },
  // Same folder as A, Changes open: the render stays mounted and receives B.
  B: { id: "ses_b", directory: folders.main },
  // Another folder, Changes open.
  C: { id: "ses_c", directory: folders.other },
  // Same folder as A, Changes not open: the render unmounts while D is routed.
  D: { id: "ses_d", directory: folders.main },
  // A pull request's folder, with files already marked viewed on GitHub. Q shares it with Changes open, R without.
  P: { id: "ses_p", directory: folders.pr },
  Q: { id: "ses_q", directory: folders.pr },
  R: { id: "ses_r", directory: folders.pr },
} satisfies Record<string, Session>
const pullRequest = {
  repo: "example/service",
  branch: "pr-branch",
  base: "main",
  number: 4521,
  title: "Add the service",
  url: "https://github.com/example/service/pull/4521",
  state: "open" as const,
  id: "PR_node",
  headSha: fixture.pr.head,
  baseSha: fixture.pr.base,
}
type SessionName = keyof typeof sessions

// The host routes a new session object on each visit.
const [routed, setRouted] = createSignal<Session>({ ...sessions.A })
const [paneShown, setPaneShown] = createSignal(true)
const [tabOpen, setTabOpen] = createSignal<Partial<Record<string, boolean>>>({})
const listed = () => !!tabOpen()[routed().id]
const panelKey = "opencode-worktree-sidebar:changes"
// The tab each session shows in place of Git changes: a PR's changes, read from `source`, or from GitHub when "".
type PrTab = { session: string; pr: PrRef; source: string }
const [prTabs, setPrTabs] = createSignal<Partial<Record<string, PrTab>>>({})
const prTab = () => prTabs()[routed().id]
const shownKey = () => {
  const tab = prTab()
  return tab ? `opencode-worktree-sidebar:${prChangesTabId(tab.pr)}` : panelKey
}
// PR details as the host's store holds them, by lower-case `owner/repo#number`.
type PrDetails = typeof pullRequest
const [prDetails, setPrDetails] = createSignal<Record<string, PrDetails>>({})

const ctx = {
  id: "opencode-worktree-sidebar",
  ui: { Icon, IconButton, Tooltip, Button, TextInput },
  t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${Object.values(vars).join(" ")}` : key),
  plural: (key: string, count: number) => `${count} ${key}`,
  toast: { show: () => {} },
  dialogs: { confirm: async () => true },
  system: { copy: async () => {} },
  desktop: { os: "macos" },
  sessions: { current: routed },
  screen: { current: () => undefined },
  layout: {
    state: (key: string, session: Session) =>
      key !== shownKey() || session.id !== routed().id || !listed() ? "closed" : paneShown() ? "visible" : "active",
    side: { width: sideWidth, resize: (_key: string, width: number) => setSideWidth(width) },
  },
  appearance: { font: () => "ui-monospace, monospace" },
}

// Host-side memory the real plugin keeps in stores, here synchronous and in memory.
const views = new Map<string, { mode: "unstaged" | "staged" | "all"; commit?: string; turn?: boolean }>()
const spots = new Map<string, ScrollSpot>()
// Sessions whose side region is at full width, which the app's header button sets.
const [expandedBy, setExpandedBy] = createSignal<Partial<Record<string, boolean>>>({})
const [revealTarget, setRevealTarget] = createSignal<{ sessionID: string; path: string; seq: number }>()
type WorkMode = "unstaged" | "staged" | "all"
const [workingTarget, setWorkingTarget] = createSignal<{ sessionID: string; seq: number; mode: WorkMode }>()
let seq = 0

const panel = createChangesPanel(ctx, {
  PolishField: PolishField as never,
  rpc: () => rpc as never,
  // As in the app, the panel's reads share one window's scheduler.
  scheduler: createScheduler(),
  switchBranch: () => {},
  changed: () => {},
  snapshot: () => undefined,
  fixFailure: () => {},
  icons: {
    commit: "commit",
    contextLess: "less",
    contextMore: "more",
    contextAll: "all",
    filter: "filter",
    split: "split",
    pr: "pr",
  },
  scrollSpots: {
    get: (key, view) => spots.get(`${key}\n${view}`),
    set: (key, view, spot) => void spots.set(`${key}\n${view}`, spot),
  },
  exitFullWidth: (id) => setExpandedBy((all) => ({ ...all, [id]: false })),
  fileList: { shown: filesShown, set: setFilesShown, width: () => 0, setWidth: () => {} },
  prefs: {
    layout: layoutPref,
    setLayout: setLayoutPref,
    wrap,
    setWrap,
    ignoreWhitespace,
    setIgnoreWhitespace,
    contextLines,
    setContextLines,
    imageMode: () => "side",
    setImageMode: () => {},
    commitOpen: () => false,
    setCommitOpen: () => {},
  },
  prompt: () => "",
  commitInstructions: () => undefined,
  view: {
    get: (id) => views.get(id),
    set: (id, view) => void views.set(id, { ...view }),
  },
  revealTarget,
  workingTarget,
  pullRequest: (directory) => (directory === folders.pr ? pullRequest : undefined),
  prDetails: {
    get: (pr) => prDetails()[prRefKey(pr).toLowerCase()],
    refresh: () => {},
  },
})

// Bumped between scenarios so each starts from a fresh mount; the panel's module caches stay warm, as in the app.
const [mountKey, setMountKey] = createSignal({})
render(
  () => (
    <Show when={mountKey()} keyed>
      {(_key) => (
        // The app's markup, which full width relies on: it hides the conversation beside the side region.
        <div data-pane-row class="pane-row">
          <div data-slot="session-chat-panel" class="chat" />
          <span
            hidden
            class="wts-panel-expand"
            data-expanded={listed() && paneShown() && expandedBy()[routed().id] ? "" : undefined}
          />
          <Show when={listed()}>
            <div
              id="review-panel"
              class="host-pane"
              style={{ display: paneShown() ? "flex" : "none", width: `${sideWidth()}px` }}
            >
              <Show
                when={prTab()}
                keyed
                fallback={<panel.View sessionID={routed().id} directory={routed().directory} />}
              >
                {(tab) => (
                  <panel.View
                    sessionID={tab.session}
                    directory={tab.source || routed().directory}
                    pr={tab.pr}
                    remote={!tab.source}
                  />
                )}
              </Show>
            </div>
          </Show>
        </div>
      )}
    </Show>
  ),
  document.getElementById("root")!,
)

// ---------- Probes ----------

const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve))
const frames = async (count: number) => {
  for (let i = 0; i < count; i++) await frame()
}
const scroller = () => document.querySelector<HTMLElement>(".wcp-diff")
const loading = () => !!document.querySelector(".wcp > .wcp-empty-state .wcp-loading")
const modeLabel = () => document.querySelector(".wcp-mode-button .wcp-mode-name")?.textContent.trim() ?? ""
/** How many files the file list counts in the current mode, or undefined while it isn't showing. */
const fileCount = () => {
  const text = document.querySelector(".wcp-all .wcp-name")?.textContent
  const count = text?.match(/\d+/)?.[0]
  return count === undefined ? undefined : Number(count)
}

/**
 * The file at the top of the diff column and how far into it, and the diff line there (its line numbers) and how far
 * into that line, measured from the DOM. The line names what you see even when the file's height is partly estimated.
 */
type Spot = { path: string; offset: number; scrollTop: number; line?: string; lineOffset?: number }
const spot = (): Spot | undefined => {
  const root = scroller()
  if (!root || root.clientHeight === 0) return undefined
  const top = root.getBoundingClientRect().top + 0.5
  for (const section of root.querySelectorAll<HTMLElement>(".wcp-file[data-path]")) {
    const box = section.getBoundingClientRect()
    if (box.top > top || box.bottom <= top) continue
    const at: Spot = {
      path: section.dataset.path!,
      offset: Math.round(top - box.top),
      scrollTop: Math.round(root.scrollTop),
    }
    for (const row of section.querySelectorAll<HTMLElement>(".wcp-line, .wcp-gap")) {
      const rect = row.getBoundingClientRect()
      if (rect.top > top || rect.bottom <= top) continue
      return { ...at, line: lineKey(row), lineOffset: Math.round(top - rect.top) }
    }
    return at
  }
  return { path: "", offset: 0, scrollTop: Math.round(root.scrollTop) }
}
/**
 * The same name for a line in either layout: its new line number, or its old one after "-" for a deleted line. In split
 * view the right cell has the new number; a row with only a left cell is a deleted line. A gap row is "gap".
 */
const lineKey = (row: HTMLElement) => {
  if (row.classList.contains("wcp-gap")) return "gap"
  const numberOf = (cell: Element | null | undefined) => cell?.querySelector(".wcp-num")?.textContent.match(/\d+/)?.[0]
  if (row.classList.contains("wcp-split-cell")) {
    const left = row.dataset.side === "left" ? row : row.previousElementSibling
    const right = row.dataset.side === "right" ? row : row.nextElementSibling
    const added = numberOf(right)
    return added ? added : `-${numberOf(left)}`
  }
  return row.dataset.kind === "del" ? `-${numberOf(row)}` : (numberOf(row) ?? "?")
}
const sameSpot = (a: Spot | undefined, b: Spot | undefined, tolerance = 3) =>
  !!a &&
  !!b &&
  a.path === b.path &&
  (a.line !== undefined && b.line !== undefined
    ? a.line === b.line && Math.abs(a.lineOffset! - b.lineOffset!) <= tolerance
    : Math.abs(a.offset - b.offset) <= tolerance)

/** Every file section on screen: whether it's collapsed and marked viewed, and where it starts in the view. */
type Shown = { path: string; collapsed: boolean; viewed: boolean; top: number }
const display = (): Shown[] => {
  const root = scroller()
  if (!root || root.clientHeight === 0) return []
  const view = root.getBoundingClientRect()
  return [...root.querySelectorAll<HTMLElement>(".wcp-file[data-path]")].flatMap((section) => {
    const box = section.getBoundingClientRect()
    if (box.bottom <= view.top || box.top >= view.bottom) return []
    const head = section.querySelector(".wcp-file-head")
    return [
      {
        path: section.dataset.path!,
        collapsed: !!head?.querySelector('.wcp-chevron[data-icon="chevron-right"]'),
        viewed: !!head?.classList.contains("wcp-file-viewed"),
        top: Math.round(box.top - view.top),
      },
    ]
  })
}
/** How `now` differs from `before`, or undefined when the same files show the same way within a few pixels. */
const displayDiff = (before: Shown[], now: Shown[]) => {
  const key = (item: Shown) => `${item.path}${item.collapsed ? " collapsed" : ""}${item.viewed ? " viewed" : ""}`
  const a = before.map(key).join(", ")
  const b = now.map(key).join(", ")
  if (a !== b) return `showed [${b}] instead of [${a}]`
  // A section that starts above the view only shows its lower part; where its top lies off screen isn't visible, and
  // in a long wrapped diff it's partly estimated. The line at the top of the view is compared through `spot`.
  const moved = now.find((item, i) => (item.top >= 0 || before[i].top >= 0) && Math.abs(item.top - before[i].top) > 3)
  return moved ? `${moved.path} moved to ${moved.top}px from ${before[now.indexOf(moved)].top}px` : undefined
}

/**
 * Waits until nothing loads and the column, its spot and the label hold still for `quietMs`. The panel works in
 * animation frames, so the suite needs a visible tab; a background tab throttles them and times this out.
 */
const settle = async (quietMs = 300, maxMs = 15_000) => {
  const started = performance.now()
  let last = ""
  let since = performance.now()
  while (performance.now() - started < maxMs) {
    await frame()
    const now = JSON.stringify([spot(), modeLabel(), loading(), inFlight, scroller()?.scrollHeight])
    if (now !== last || inFlight > 0 || loading()) since = performance.now()
    last = now
    if (performance.now() - since >= quietMs) return true
  }
  timeouts.push(last)
  return false
}
const timeouts: string[] = []

// Resolves once a frame has rendered: after its animation callbacks, resize observers and layout, which is what was
// painted. Sampling inside the frame callback would catch layouts that the same frame corrects before painting.
// A channel per call, so two watchers sampling the same frames don't take each other's message.
const painted = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => {
      const channel = new MessageChannel()
      channel.port1.onmessage = () => {
        channel.port1.close()
        resolve()
      }
      channel.port2.postMessage(0)
    }),
  )

/** Records what's painted every frame for `ms`. */
const watch = async (ms = 1500) => {
  const samples: {
    t: number
    loading: boolean
    label: string
    count: number | undefined
    spot: ReturnType<typeof spot>
    display: Shown[]
  }[] = []
  const started = performance.now()
  while (performance.now() - started < ms) {
    await painted()
    samples.push({
      t: Math.round(performance.now() - started),
      loading: loading(),
      label: modeLabel(),
      count: fileCount(),
      spot: spot(),
      display: display(),
    })
  }
  return samples
}

// ---------- Actions ----------

const route = (name: SessionName) => setRouted({ ...sessions[name] })
const workingFiles = async () => {
  const response = await fetch("/rpc/gitChanges", { method: "POST", body: JSON.stringify({ directory: folders.main }) })
  return ((await response.json()) as { files: { path: string }[] }).files.map((file) => file.path)
}

type View = "unstaged" | "staged" | "all" | "all-commits" | "commit-2"
const VIEW_LABEL: Record<View, (subjects: string[]) => string> = {
  unstaged: () => "changes.mode.unstaged",
  staged: () => "changes.mode.staged",
  all: () => "changes.mode.all",
  "all-commits": () => "changes.allCommits",
  "commit-2": (subjects) => subjects[1] ?? "?",
}
const until = async (check: () => boolean, ms = 5000) => {
  const started = performance.now()
  while (!check()) {
    if (performance.now() - started > ms) throw new Error("Timed out waiting for the panel")
    await frame()
  }
}
let subjects: string[] = []
const pickView = async (view: View) => {
  document.querySelector<HTMLElement>(".wcp-mode-button")!.click()
  await until(() => !!document.querySelector(".wcp-mode-menu"))
  if (view === "unstaged" || view === "staged" || view === "all") {
    const index = ["unstaged", "staged", "all"].indexOf(view)
    document.querySelectorAll<HTMLElement>(".wcp-mode-menu > .wcp-mode-option")[index].click()
  } else {
    document.querySelector<HTMLElement>(".wcp-commits-item > .wcp-mode-option")!.click()
    await until(() => document.querySelectorAll(".wcp-submenu .wcp-mode-option").length > 1)
    const options = document.querySelectorAll<HTMLElement>(".wcp-submenu .wcp-mode-option")
    subjects = [...options].slice(1).map((option) => option.querySelector(".wcp-subject")?.textContent ?? "")
    options[view === "all-commits" ? 0 : 2].click()
  }
  await settle()
}
const labelOf = (view: View) => VIEW_LABEL[view](subjects)

/** Scrolls the diff column the way a person does: to a point in the list, then partway into the file there. */
const scrollDeep = async (ratio: number, into = 173) => {
  const root = scroller()!
  // A person's scroll starts with an input event, which the panel takes as ending any restore it's holding.
  root.dispatchEvent(new WheelEvent("wheel", { bubbles: true }))
  root.scrollTop = Math.round(root.scrollHeight * ratio)
  await settle()
  root.dispatchEvent(new WheelEvent("wheel", { bubbles: true }))
  root.scrollTop += into
  await settle()
  return spot()
}

type Away = "same-folder" | "other-folder" | "unmount" | "hide" | "rapid"
// Where each home session goes for each way of leaving it.
const AWAY_TO: Record<"A" | "P", Record<Exclude<Away, "hide">, SessionName>> = {
  A: { "same-folder": "B", "other-folder": "C", unmount: "D", rapid: "B" },
  P: { "same-folder": "Q", "other-folder": "A", unmount: "R", rapid: "Q" },
}
/** Leaves `home` in one of the ways the host can, checking the session shown meanwhile, then returns. */
const awayAndBack = async (away: Away, expectAway?: string, home: "A" | "P" = "A") => {
  const issues: string[] = []
  if (away === "hide") {
    setPaneShown(false)
    await frames(10)
    setPaneShown(true)
  } else if (away === "rapid") {
    route(AWAY_TO[home].rapid)
    await frame()
    route(home)
  } else {
    route(AWAY_TO[home][away])
    await settle()
    if (expectAway !== undefined && away !== "unmount" && modeLabel() !== expectAway)
      issues.push(`while away, the other session showed "${modeLabel()}" instead of its own "${expectAway}"`)
    route(home)
  }
  return issues
}

/** Compares what the panel shows after a return with what was on screen when A was left. */
const checkReturn = (
  samples: Awaited<ReturnType<typeof watch>>,
  before: { label: string; spot: ReturnType<typeof spot>; display?: Shown[] },
  options: { allowLoading?: boolean } = {},
) => {
  const issues: string[] = []
  // Every frame from the first one back, so a flash of other content counts even if it settles where it was.
  if (before.display) {
    const off = samples.map((sample) => ({ t: sample.t, diff: displayDiff(before.display!, sample.display) }))
    const bad = off.filter((item) => item.diff)
    if (bad.length)
      issues.push(
        `display differed in ${bad.length} of ${samples.length} frames, first at ${bad[0].t}ms: ${bad[0].diff}` +
          (bad.at(-1) !== bad[0] ? `; last at ${bad.at(-1)!.t}ms: ${bad.at(-1)!.diff}` : ""),
      )
  }
  if (!options.allowLoading && samples.some((sample) => sample.loading))
    issues.push(`showed the loading state for ${samples.filter((sample) => sample.loading).length} frames`)
  const labels = [...new Set(samples.map((sample) => sample.label))]
  if (labels.length > 1 || labels[0] !== before.label)
    issues.push(`label went through ${JSON.stringify(labels)}, expected "${before.label}"`)
  const shown = samples.filter((sample) => sample.spot && !sample.loading)
  const final = shown[shown.length - 1]?.spot
  if (!sameSpot(final, before.spot))
    issues.push(`ended at ${JSON.stringify(final)}, expected ${JSON.stringify(before.spot)}`)
  // Any frame away from the spot after the first restored frame is a visible jump.
  const firstGood = shown.findIndex((sample) => sameSpot(sample.spot, before.spot))
  if (firstGood !== -1) {
    const drift = shown.slice(firstGood).filter((sample) => !sameSpot(sample.spot, before.spot, 8))
    if (drift.length)
      issues.push(`jumped away after restoring in ${drift.length} frames, e.g. ${JSON.stringify(drift[0])}`)
  } else if (shown.length) issues.push("never showed the saved spot")
  return issues
}

// ---------- Scenarios ----------

type Result = { name: string; pass: boolean; issues: string[]; ms: number }

const reset = async (open: SessionName[] = ["A", "B", "C"], home: SessionName = "A") => {
  views.clear()
  spots.clear()
  setExpandedBy({})
  setRevealTarget(undefined)
  setWorkingTarget(undefined)
  // Real time has passed too, so keeping the offset never moves the clock backward.
  setPaneShown(true)
  setDiffLatency(0)
  setSideWidth(900)
  setWrap(false)
  setLayoutPref("unified")
  setContextLines(3)
  setIgnoreWhitespace(false)
  setFilesShown(true)
  setPrTabs({})
  methodLatency.clear()
  failNext.clear()
  await fetch("/rpc/testAgentUndo", { method: "POST" })
  setTabOpen(Object.fromEntries(open.map((name) => [sessions[name].id, true])))
  setRouted({ ...sessions[home] })
  setMountKey({})
  await settle()
}

/** Gives B and C views of their own, so a view leaking between sessions shows. */
const seedOthers = async () => {
  route("B")
  await settle()
  await pickView("staged")
  route("C")
  await settle()
  await pickView("all-commits")
  route("A")
  await settle()
}

const scenarios: Record<string, () => Promise<string[]>> = {}
const VIEWS: View[] = ["all", "all-commits", "commit-2"]
const AWAYS: Away[] = ["same-folder", "other-folder", "unmount", "hide", "rapid"]

for (const view of VIEWS)
  for (const away of AWAYS)
    scenarios[`${view} / ${away}`] = async () => {
      await reset()
      await seedOthers()
      await pickView(view)
      const before = { label: labelOf(view), spot: await scrollDeep(0.45), display: display() }
      if (modeLabel() !== before.label) return [`could not set up: label "${modeLabel()}"`]
      const expectAway =
        away === "same-folder" ? "changes.mode.staged" : away === "other-folder" ? "changes.allCommits" : undefined
      const issues = await awayAndBack(away, expectAway)
      return [...issues, ...checkReturn(await watch(), before)]
    }

// A pull request under review in "all commits": its viewed files come from GitHub, start collapsed, and arrive a
// while after the diff itself.
const prSetup = async () => {
  await fetch("/rpc/testResetViewed", { method: "POST" })
  await reset(["P", "Q", "A"], "P")
  await pickView("all-commits")
  await until(() => !!document.querySelector(".wcp-file-head.wcp-file-viewed"), 8000)
  await settle()
}
const PR_SPOTS = { top: 0, middle: 0.45, deep: 0.9 } as const
for (const [where, ratio] of Object.entries(PR_SPOTS))
  for (const away of AWAYS)
    scenarios[`pr ${where} / ${away}`] = async () => {
      await prSetup()
      if (ratio === 0) {
        const shown = display()
        if (!shown.slice(0, 5).every((item) => item.viewed && item.collapsed))
          return [`could not set up: the first files aren't collapsed and viewed: ${JSON.stringify(shown.slice(0, 5))}`]
      } else await scrollDeep(ratio)
      const before = { label: labelOf("all-commits"), spot: spot(), display: display() }
      const issues = await awayAndBack(away, undefined, "P")
      return [...issues, ...checkReturn(await watch(2500), before)]
    }

scenarios["pr: your own viewed and collapse toggles survive a return"] = async () => {
  await prSetup()
  // Mark the first file that isn't viewed, which collapses it, then expand the first viewed file.
  const heads = () => [...document.querySelectorAll<HTMLElement>(".wcp-diff .wcp-file-head")]
  const unviewed = heads().find((head) => !head.classList.contains("wcp-file-viewed"))
  if (!unviewed) return ["could not set up: every file on screen is viewed"]
  unviewed.querySelector<HTMLElement>(".wcp-viewed .wcp-check")!.click()
  await settle()
  heads()[0].click()
  await settle()
  const shown = display()
  if (shown[0]?.collapsed || !shown[0]?.viewed) return [`could not set up: ${JSON.stringify(shown[0])}`]
  const before = { label: labelOf("all-commits"), spot: spot(), display: display() }
  const issues: string[] = []
  for (const away of ["same-folder", "unmount", "other-folder"] as const) {
    issues.push(...(await awayAndBack(away, undefined, "P")))
    issues.push(...checkReturn(await watch(2500), before).map((issue) => `${away}: ${issue}`))
  }
  return issues
}

/** Puts the side region at full width, from a width narrow enough to hide the file list until then. */
const expand = async () => {
  setSideWidth(600)
  await settle()
  setExpandedBy((all) => ({ ...all, [routed().id]: true }))
  await settle()
  if (document.querySelector('[data-slot="session-chat-panel"]')!.checkVisibility())
    throw new Error("The side region didn't take the full width")
}

/** Scrolls the whole diff column through the view, so every file's diff loads. */
const scrollThrough = async () => {
  const root = scroller()!
  root.dispatchEvent(new WheelEvent("wheel", { bubbles: true }))
  root.scrollTop = 0
  await settle()
  while (root.scrollTop + root.clientHeight < root.scrollHeight - 2) {
    root.dispatchEvent(new WheelEvent("wheel", { bubbles: true }))
    root.scrollTop += root.clientHeight * 2
    await settle(150)
  }
}
const notifyChanged = (directory: string) => {
  for (const listener of listeners) listener({ data: { directory } })
}

const CONDITIONS: Record<string, Condition<Session>> = {
  // Expanding hides the conversation, so the panel widens on every return to an expanded session and narrows when it
  // leaves; across 640px the file list shows and hides too.
  expanded: { setup: () => expand() },
  "expanded, wrapped": { setup: () => (setWrap(true), expand()) },
  "wrapped, no file list": { setup: () => (setWrap(true), setFilesShown(false)) },
  split: { setup: () => (setLayoutPref("split"), setSideWidth(1100)) },
  // The side region settling at its width just after the session shows, as when the app restores its layout.
  "pane resizes on return": {
    settles: true,
    setup: () => setWrap(true),
    back: async () => {
      setSideWidth(700)
      for (let width = 700; width <= 900; width += 40) {
        await frame()
        setSideWidth(width)
      }
    },
  },
  // Scrolling all the way through two other sessions, one in another folder, whose list this one's then replaces.
  "other sessions scrolled": {
    views: ["pr deep"],
    aways: ["same-folder"],
    away: async () => {
      for (const [name, view] of [
        ["Q", "all-commits"],
        ["B", "all"],
      ] as const) {
        route(name)
        await settle()
        await pickView(view)
        await scrollThrough()
      }
      setDiffLatency(1500)
    },
    watchMs: 5000,
  },
  // This session's diffs have left the shared cache, and are slow to come back.
  "diffs evicted, slow to reload": { refetches: true, away: () => (evictDiffs(), setDiffLatency(1500)), watchMs: 5000 },
  // The agent edits a file near the top of the list, and the file watcher reports it.
  "agent edits while away": {
    views: ["all"],
    away: async (home) => {
      await fetch("/rpc/testAgent", { method: "POST", body: JSON.stringify({ kind: "edit" }) })
      notifyChanged(home.directory)
      await settle()
    },
  },
  // The agent commits a change to a file early in the branch, so the commit range gets a new head.
  "agent commits while away": {
    views: ["all-commits"],
    away: async (home) => {
      await fetch("/rpc/testAgent", { method: "POST", body: JSON.stringify({ kind: "commit" }) })
      notifyChanged(home.directory)
      await settle()
    },
  },
  "diffs evicted, very slow to reload": {
    views: ["all", "all-commits"],
    refetches: true,
    away: () => (evictDiffs(), setDiffLatency(4500)),
    watchMs: 8000,
  },
  // A refresh right after returning, then the panel's own poll, which runs every few seconds.
  "refresh after return": { back: async () => notifyChanged(routed().directory), watchMs: 6500 },
}
for (const [condition, options] of Object.entries(CONDITIONS))
  for (const view of options.views ?? (["all", "all-commits", "pr deep"] as const))
    for (const away of options.aways ?? (["same-folder", "unmount"] as const))
      scenarios[`${condition} · ${view} / ${away}`] = async () => {
        const home = view === "pr deep" ? "P" : "A"
        if (home === "P") await fetch("/rpc/testResetViewed", { method: "POST" })
        await reset(home === "P" ? ["P", "Q", "A", "B"] : ["A", "B", "C", "Q"], home)
        await options.setup?.(sessions[home])
        await settle()
        const pick = view === "all" ? "all" : "all-commits"
        await pickView(pick)
        if (home === "P") await until(() => !!document.querySelector(".wcp-file-head.wcp-file-viewed"), 8000)
        await scrollDeep(view === "pr deep" ? 0.9 : 0.45)
        const before = { label: labelOf(pick), spot: spot(), display: display() }
        if (away === "same-folder") route(AWAY_TO[home]["same-folder"])
        else route(AWAY_TO[home].unmount)
        await settle()
        await options.away?.(sessions[home])
        const callsBefore = calls.length
        route(home)
        const writes: string[] = []
        if (params.has("trace"))
          void until(() => !!scroller()).then(() => {
            const root = scroller()!
            const native = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!
            const started = performance.now()
            Object.defineProperty(root, "scrollTop", {
              configurable: true,
              get: () => native.get!.call(root),
              set: (value: number) => {
                const at = new Error()
                  .stack!.split("\n")[2]
                  .trim()
                  .replace(/.*\/src\//, "")
                writes.push(
                  `${Math.round(performance.now() - started)}ms ${Math.round(root.scrollTop)}→${Math.round(value)} w${sideWidth()} ${at}`,
                )
                native.set!.call(root, value)
              },
            })
          })
        const backing = options.back?.()
        const samples = await watch(options.watchMs ?? 2500)
        await backing
        if (options.refetches && !calls.slice(callsBefore).some((call) => call.method === "gitFileDiff"))
          return ["could not set up: the diffs were still cached"]
        if (!options.settles) return checkReturn(samples, before)
        await settle()
        const end = displayDiff(before.display, display())
        if (!end && sameSpot(spot(), before.spot)) return []
        return [
          ...(sameSpot(spot(), before.spot)
            ? []
            : [`ended at ${JSON.stringify(spot())}, expected ${JSON.stringify(before.spot)}`]),
          ...(end ? [`ended differently: ${end}`] : []),
          ...writes.map((write) => `write ${write}`),
        ]
      }

scenarios["pr: viewed files start collapsed in a second session"] = async () => {
  await fetch("/rpc/testResetViewed", { method: "POST" })
  await reset(["P", "Q", "A"], "P")
  await pickView("all-commits")
  await until(() => !!document.querySelector(".wcp-file-head.wcp-file-viewed"), 8000)
  route("Q")
  await settle()
  await pickView("all-commits")
  const open = display().filter((file) => file.viewed && !file.collapsed)
  return open.map((file) => `viewed but expanded: ${file.path}`)
}

scenarios["return twice keeps the latest spot"] = async () => {
  await reset()
  await pickView("all-commits")
  await scrollDeep(0.3)
  await awayAndBack("same-folder")
  await settle()
  const before = { label: labelOf("all-commits"), spot: await scrollDeep(0.7) }
  await awayAndBack("same-folder")
  return checkReturn(await watch(), before)
}

scenarios["scroll right before leaving is kept"] = async () => {
  await reset()
  await pickView("all-commits")
  await scrollDeep(0.3)
  const root = scroller()!
  root.dispatchEvent(new WheelEvent("wheel", { bubbles: true }))
  root.scrollTop += 900
  await frame()
  const before = { label: labelOf("all-commits"), spot: spot() }
  route("B")
  await settle()
  route("A")
  return checkReturn(await watch(), before)
}

scenarios["a handled reveal isn't replayed"] = async () => {
  await reset(["A", "B"])
  await pickView("all")
  const path = (await workingFiles()).at(-3)
  if (!path) return ["could not set up: no changed files"]
  setRevealTarget({ sessionID: sessions.A.id, path, seq: ++seq })
  await settle()
  await wait(3200)
  const before = { label: labelOf("all"), spot: await scrollDeep(0.1) }
  const issues: string[] = []
  for (const away of ["same-folder", "unmount"] as const) {
    issues.push(...(await awayAndBack(away)))
    issues.push(...checkReturn(await watch(), before).map((issue) => `${away}: ${issue}`))
  }
  return issues
}

scenarios["a reveal for another session waits for it"] = async () => {
  await reset(["A", "B"])
  await pickView("all")
  const before = { label: labelOf("all"), spot: await scrollDeep(0.5) }
  const path = (await workingFiles())[1]
  setRevealTarget({ sessionID: sessions.B.id, path, seq: ++seq })
  await frames(5)
  const issues = checkReturn(await watch(500), before).map((issue) => `before switching: ${issue}`)
  route("B")
  await settle()
  if (spot()?.path !== path) issues.push(`B did not reveal ${path}: at ${JSON.stringify(spot())}`)
  return issues
}

scenarios["first visit shows the session's own saved view"] = async () => {
  await reset()
  views.set(sessions.B.id, { mode: "staged" })
  views.set(sessions.C.id, { mode: "all", commit: "all" })
  await pickView("unstaged")
  const issues: string[] = []
  route("B")
  await settle()
  if (modeLabel() !== "changes.mode.staged") issues.push(`B showed "${modeLabel()}", saved "changes.mode.staged"`)
  route("C")
  await settle()
  if (modeLabel() !== "changes.allCommits") issues.push(`C showed "${modeLabel()}", saved "changes.allCommits"`)
  if (views.get(sessions.B.id)?.mode !== "staged")
    issues.push(`B's saved view became ${JSON.stringify(views.get(sessions.B.id))}`)
  return issues
}

// ---------- Working copy requests and the cached list ----------

const MODE_LABEL: Record<WorkMode, string> = {
  unstaged: "changes.mode.unstaged",
  staged: "changes.mode.staged",
  all: "changes.mode.all",
}
/** What the sidebar's ✱ and the Changes menu items ask for: the session's working copy, saved as its view. */
const requestWorking = (name: SessionName, mode: WorkMode) => {
  const id = sessions[name].id
  views.set(id, { mode })
  setTabOpen((open) => ({ ...open, [id]: true }))
  setWorkingTarget({ sessionID: id, seq: ++seq, mode })
}
/** The folder's working copy as git has it now: how many files each mode lists. */
const freshCounts = async (directory: string) => {
  const response = await fetch("/rpc/gitChanges", { method: "POST", body: JSON.stringify({ directory }) })
  const files = ((await response.json()) as { files: { staged?: string; unstaged?: string }[] }).files
  return {
    unstaged: files.filter((file) => file.unstaged).length,
    staged: files.filter((file) => file.staged).length,
    all: files.length,
  }
}
/**
 * Checks frames painted while a list loads in place of a cached one, which the scenario made a different length:
 * every frame either shows the loading state or lists as many files as the fresh list, which `expected` describes.
 */
const checkFresh = (samples: Awaited<ReturnType<typeof watch>>, expected: { label: string; count: number }) => {
  const issues: string[] = []
  const listing = samples.filter((sample) => !sample.loading && sample.count !== undefined)
  const wrong = listing.filter((sample) => sample.count !== expected.count)
  if (wrong.length)
    issues.push(`listed ${wrong[0].count} files at ${wrong[0].t}ms; git has ${expected.count} (${wrong.length} frames)`)
  const last = samples.at(-1)
  if (last?.label !== expected.label) issues.push(`ended on "${last?.label}", expected "${expected.label}"`)
  if (last?.count !== expected.count) issues.push(`ended listing ${last?.count} files, expected ${expected.count}`)
  return issues
}

scenarios["working request from all commits shows the working copy, unfiltered"] = async () => {
  await reset(["A", "B"])
  await pickView("all-commits")
  await scrollDeep(0.45)
  const search = document.querySelector<HTMLInputElement>(".wcp-search input")!
  search.value = "module-0"
  search.dispatchEvent(new InputEvent("input", { bubbles: true }))
  await settle()
  // The fixture's working copy mixes staged-only and unstaged files, so a request for unstaged ends on all.
  const counts = await freshCounts(folders.main)
  requestWorking("A", "unstaged")
  const issues = checkFresh(await watch(), { label: MODE_LABEL.all, count: counts.all })
  if (search.isConnected && search.value) issues.push(`the search kept "${search.value}"`)
  if (views.get(sessions.A.id)?.commit) issues.push(`A's saved view kept ${JSON.stringify(views.get(sessions.A.id))}`)
  return issues
}

for (const away of ["same-folder", "unmount"] as const)
  scenarios[`working request never shows the cached list / ${away}`] = async () => {
    await reset(["A", "B"])
    await pickView("all")
    route(AWAY_TO.A[away])
    await settle()
    // A file appears without a change notification, so the list cached for the folder is now a file short.
    await fetch("/rpc/testAgent", { method: "POST", body: JSON.stringify({ kind: "new" }) })
    const counts = await freshCounts(folders.main)
    requestWorking("A", "all")
    route("A")
    return checkFresh(await watch(), { label: MODE_LABEL.all, count: counts.all })
  }

scenarios["working request with everything staged opens on staged"] = async () => {
  await reset(["A", "C"])
  await fetch("/rpc/testStageAll", { method: "POST" })
  route("C")
  await settle()
  await pickView("all-commits")
  const counts = await freshCounts(folders.other)
  if (counts.unstaged !== 0 || counts.staged === 0) return [`could not set up: ${JSON.stringify(counts)}`]
  requestWorking("C", "staged")
  const samples = await watch()
  const issues = checkFresh(samples, { label: MODE_LABEL.staged, count: counts.staged })
  const labels = [...new Set(samples.map((sample) => sample.label))]
  if (labels.length > 1) issues.push(`label went through ${JSON.stringify(labels)}`)
  return issues
}

scenarios["working request from a stale count ends on the mode that lists every file"] = async () => {
  await reset(["A", "C"])
  await fetch("/rpc/testStageAll", { method: "POST" })
  route("C")
  await settle()
  const counts = await freshCounts(folders.other)
  // The sidebar checked before the files were staged, so it asks for unstaged.
  requestWorking("C", "unstaged")
  return checkFresh(await watch(), { label: MODE_LABEL.staged, count: counts.staged })
}

scenarios["a handled working request isn't replayed"] = async () => {
  await reset(["A", "B"])
  requestWorking("A", "unstaged")
  await settle()
  await pickView("all-commits")
  const before = { label: labelOf("all-commits"), spot: await scrollDeep(0.3) }
  const issues: string[] = []
  for (const away of ["same-folder", "unmount"] as const) {
    issues.push(...(await awayAndBack(away)))
    issues.push(...checkReturn(await watch(), before).map((issue) => `${away}: ${issue}`))
  }
  return issues
}

scenarios["a working request for another session waits for it"] = async () => {
  await reset(["A", "B"])
  await pickView("all-commits")
  const before = { label: labelOf("all-commits"), spot: await scrollDeep(0.5) }
  requestWorking("B", "all")
  await frames(5)
  const issues = checkReturn(await watch(500), before).map((issue) => `before switching: ${issue}`)
  const counts = await freshCounts(folders.main)
  route("B")
  await settle()
  if (modeLabel() !== MODE_LABEL.all) issues.push(`B showed "${modeLabel()}", expected "${MODE_LABEL.all}"`)
  if (fileCount() !== counts.all) issues.push(`B listed ${fileCount()} files, expected ${counts.all}`)
  return issues
}

scenarios["a cached list older than 15 minutes isn't shown"] = async () => {
  await reset(["A", "B"])
  await pickView("all")
  route("D")
  await settle()
  await fetch("/rpc/testAgent", { method: "POST", body: JSON.stringify({ kind: "new" }) })
  const counts = await freshCounts(folders.main)
  aheadBy(16 * 60_000)
  route("A")
  return checkFresh(await watch(), { label: MODE_LABEL.all, count: counts.all })
}

scenarios["a cached list under 15 minutes old shows at once"] = async () => {
  await reset(["A", "B"])
  await pickView("all")
  const before = { label: labelOf("all"), spot: await scrollDeep(0.3) }
  route("D")
  await settle()
  aheadBy(14 * 60_000)
  route("A")
  return checkReturn(await watch(), before)
}

// ---------- Scrolling in place ----------

/** A scroll by `by` pixels the way a person scrolls: an input event, then the scroll. */
const userScroll = async (by: number) => {
  const root = scroller()!
  root.dispatchEvent(new WheelEvent("wheel", { bubbles: true }))
  root.scrollTop += by
  await settle()
}
const viewTop = () => scroller()!.getBoundingClientRect().top
/**
 * Scrolls a point partway down the list to the top, then the first row below that `pick` accepts to the very top of
 * the view, so the spot names that row with no offset into it.
 */
const scrollToRow = async (pick: (row: HTMLElement) => boolean, ratio: number | null = 0.45) => {
  if (ratio !== null) await scrollDeep(ratio, 0)
  const candidates = [...scroller()!.querySelectorAll<HTMLElement>(".wcp-line[data-idx]")].filter(
    (row) => row.getBoundingClientRect().top > viewTop() + 80 && !row.classList.contains("wcp-split-cell"),
  )
  const split = [...scroller()!.querySelectorAll<HTMLElement>(".wcp-split-cell[data-side='right'][data-idx]")].filter(
    (row) => row.getBoundingClientRect().top > viewTop() + 80,
  )
  const row = [...candidates, ...split].find(pick)
  if (!row)
    throw new Error(`No row to scroll to among ${candidates.length + split.length}, at ${JSON.stringify(spot())}`)
  await userScroll(row.getBoundingClientRect().top - viewTop())
  return spot()
}
const changedRow = (row: HTMLElement) => row.dataset.kind === "add" || row.dataset.kind === "blended"
/** A context line with at least `count` context lines on each side. */
const quietRow = (count: number) => (row: HTMLElement) => {
  const around: (Element | null)[] = [row]
  for (let i = 0, before = row.previousElementSibling, after = row.nextElementSibling; i < count; i++) {
    around.push(before, after)
    before = before?.previousElementSibling ?? null
    after = after?.nextElementSibling ?? null
  }
  return around.every((item) => item instanceof HTMLElement && item.dataset.kind === "context")
}
// A working-copy file with long unchanged stretches between its changes, which show as gaps.
const SCOPED = "src/area-5/scoped.ts"
const openScoped = async () => {
  await pickView("all")
  setRevealTarget({ sessionID: sessions.A.id, path: SCOPED, seq: ++seq })
  await settle()
  await until(() => !!scroller()!.querySelector(".wcp-gap"))
}
const inScoped = (pick: (row: HTMLElement) => boolean) => (row: HTMLElement) =>
  row.closest<HTMLElement>(".wcp-file")?.dataset.path === SCOPED && pick(row)
/** The code shown in the row at the top of the view. */
const topText = () => {
  const root = scroller()
  if (!root) return undefined
  const top = viewTop() + 0.5
  for (const row of root.querySelectorAll<HTMLElement>(".wcp-line[data-idx]")) {
    const rect = row.getBoundingClientRect()
    if (rect.top <= top && rect.bottom > top) return row.querySelector(".wcp-code")?.textContent ?? ""
  }
  return undefined
}

/**
 * Checks that every painted frame shows `expected` at the top. Frames whose top row is still loading (no line at the
 * top) are let through when `loads` is set, as long as the frames that do show lines show the expected one.
 */
const checkSteady = (
  samples: Awaited<ReturnType<typeof watch>>,
  expected: Spot | undefined,
  options: { loads?: boolean } = {},
) => {
  const shown = samples.filter((sample) => sample.spot && !(options.loads && sample.spot.line === undefined))
  const off = shown.filter((sample) => !sameSpot(sample.spot, expected))
  const issues: string[] = []
  if (off.length)
    issues.push(
      `${off.length} of ${samples.length} frames showed another spot, first at ${off[0].t}ms: ` +
        `${JSON.stringify(off[0].spot)}; expected ${JSON.stringify(expected)}`,
    )
  const final = samples.at(-1)?.spot
  if (!sameSpot(final, expected)) issues.push(`ended at ${JSON.stringify(final)}`)
  return issues
}

const clickShowAllLines = async () => {
  const button = document.querySelector<HTMLElement>('[aria-label="changes.showAllLines"]')
  if (button) return button.click()
  document.querySelector<HTMLElement>('[aria-label="changes.more"]')!.click()
  await until(() => !!document.querySelector(".wcp-more-menu"))
  const label = [...document.querySelectorAll(".wcp-more-menu .wcp-more-label")].find(
    (item) => item.textContent === "changes.showAllLines",
  )
  label!.closest<HTMLElement>("button")!.click()
}

// A setting changed while reading: the line at the top stays at the top, in every frame.
type Toggle = { setup?: () => unknown; act: () => unknown; loads?: boolean }
const TOGGLES: Record<string, Toggle> = {
  "wrap on": { setup: () => setSideWidth(520), act: () => setWrap(true) },
  "wrap off": { setup: () => (setSideWidth(520), setWrap(true)), act: () => setWrap(false) },
  "split on": { setup: () => setSideWidth(1100), act: () => setLayoutPref("split") },
  "split off": { setup: () => (setSideWidth(1100), setLayoutPref("split")), act: () => setLayoutPref("unified") },
  "more context": { act: () => setContextLines(12) },
  "less context": { setup: () => setContextLines(12), act: () => setContextLines(3) },
  "show all lines": { act: clickShowAllLines },
  "ignore whitespace": { act: () => setIgnoreWhitespace(true), loads: true },
  "narrower while wrapped": { setup: () => setWrap(true), act: () => setSideWidth(520) },
  "file list hidden while wrapped": {
    setup: () => (setSideWidth(1100), setWrap(true)),
    act: () => setFilesShown(false),
  },
}
for (const [name, toggle] of Object.entries(TOGGLES))
  for (const view of ["all", "all-commits"] as const)
    scenarios[`in place: ${name} · ${view}`] = async () => {
      await reset(["A", "B"])
      await toggle.setup?.()
      await settle()
      await pickView(view)
      const before = await scrollToRow(changedRow)
      await toggle.act()
      return checkSteady(await watch(toggle.loads ? 3000 : 1500), before, { loads: toggle.loads })
    }

scenarios["in place: fewer context lines show the gap that hides the top line, and more bring it back"] = async () => {
  await reset(["A", "B"])
  setContextLines(12)
  await openScoped()
  const before = await scrollToRow(inScoped(quietRow(5)), null)
  setContextLines(3)
  const issues: string[] = []
  const hidden = await watch(1000)
  const wrong = hidden.filter((sample) => sample.spot?.path !== before?.path || sample.spot?.line !== "gap")
  if (wrong.length) issues.push(`with less context, ${wrong.length} frames showed ${JSON.stringify(wrong[0].spot)}`)
  setContextLines(12)
  issues.push(...checkSteady(await watch(1000), before).map((issue) => `back: ${issue}`))
  return issues
}

scenarios["in place: expanding a gap above the top line"] = async () => {
  await reset(["A", "B"])
  await openScoped()
  // A row with a gap a little above it in the same file, so the gap is mounted but off screen once the row is on top.
  const before = await scrollToRow(
    inScoped((row) => {
      let item = row.previousElementSibling
      for (let i = 0; i < 6 && item; i++, item = item.previousElementSibling)
        if (item.classList.contains("wcp-gap")) return true
      return false
    }),
    null,
  )
  const gaps = [...scroller()!.querySelectorAll<HTMLElement>(".wcp-gap")].filter(
    (gap) => gap.getBoundingClientRect().bottom <= viewTop(),
  )
  const gap = gaps.at(-1)
  if (!gap) return ["could not set up: no gap above the top"]
  gap.querySelector<HTMLElement>(".wcp-gap-label")!.click()
  return checkSteady(await watch(1000), before)
}

scenarios["in place: selecting a line above the top opens its bar without moving the view"] = async () => {
  await reset(["A", "B"])
  await pickView("all-commits")
  const before = await scrollToRow(changedRow)
  const above = [...scroller()!.querySelectorAll<HTMLElement>(".wcp-line[data-idx]")].filter(
    (row) => row.getBoundingClientRect().bottom <= viewTop(),
  )
  const row = above.at(-3)
  if (!row) return ["could not set up: no line above the top"]
  row.querySelector(".wcp-num")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }))
  window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  const samples = await watch(1000)
  if (!document.querySelector(".wcp-sel-bar-row")) return ["could not set up: no selection bar"]
  return checkSteady(samples, before)
}

scenarios["in place: collapsing the file you're reading keeps its header at the top"] = async () => {
  await reset(["A", "B"])
  await pickView("all-commits")
  const before = await scrollToRow(changedRow)
  const section = scroller()!.querySelector<HTMLElement>(`.wcp-file[data-path="${CSS.escape(before!.path)}"]`)!
  section.querySelector<HTMLElement>(".wcp-file-head")!.click()
  const samples = await watch(1000)
  const wrong = samples.filter((sample) => sample.spot?.path !== before!.path || sample.spot.offset > 3)
  return wrong.length ? [`${wrong.length} frames showed ${JSON.stringify(wrong.at(-1)!.spot)}`] : []
}

/** The file listed after `path` in the file list. */
const nextShown = (path: string) => {
  const paths = [...document.querySelectorAll<HTMLElement>(".wcp-list .wcp-row.wcp-file")].map((row) => row.title)
  return paths[paths.indexOf(path) + 1]
}
/** Checks frames after an action that takes the top file away: each shows it as before, or `next` at the top. */
const checkMovedOn = (samples: Awaited<ReturnType<typeof watch>>, before: Spot | undefined, next: string) => {
  const atNext = (s: Spot | undefined) => s?.path === next && s.offset <= 3
  const wrong = samples.filter((sample) => !sameSpot(sample.spot, before) && !atNext(sample.spot))
  const issues = wrong.length
    ? [`${wrong.length} frames showed ${JSON.stringify(wrong[0].spot)}, between ${before?.path} and ${next}`]
    : []
  if (!atNext(samples.at(-1)?.spot)) issues.push(`ended at ${JSON.stringify(samples.at(-1)?.spot)}, expected ${next}`)
  const back = samples.findIndex((sample) => atNext(sample.spot))
  if (back !== -1 && samples.slice(back).some((sample) => !atNext(sample.spot)))
    issues.push("went back to the old file after showing the next one")
  return issues
}

scenarios["in place: marking the file you're reading viewed moves to the next file"] = async () => {
  await prSetup()
  await scrollDeep(0.45)
  const top = spot()!
  const section = scroller()!.querySelector<HTMLElement>(`.wcp-file[data-path="${CSS.escape(top.path)}"]`)!
  if (section.querySelector(".wcp-file-head.wcp-file-viewed")) return ["could not set up: the top file is viewed"]
  const before = await scrollToRow((row) => row.closest<HTMLElement>(".wcp-file")?.dataset.path === top.path, 0.45)
  section.querySelector<HTMLElement>(".wcp-viewed .wcp-check")!.click()
  const samples = await watch(1500)
  // The file list is windowed, so the next file is the one the viewed file now sits right above.
  const final = samples.at(-1)?.spot
  const paths = [...scroller()!.querySelectorAll<HTMLElement>(".wcp-file[data-path]")].map((s) => s.dataset.path!)
  const next =
    final && paths[paths.indexOf(final.path) - 1] === before!.path ? final.path : `the file after ${before!.path}`
  return checkMovedOn(samples, before, next)
}

scenarios["in place: staging the file at the top moves to the next file"] = async () => {
  await reset(["A", "B"])
  await pickView("unstaged")
  const before = await scrollToRow(changedRow, 0.3)
  const next = nextShown(before!.path)
  if (!next) return ["could not set up: no file after the top one"]
  const section = scroller()!.querySelector<HTMLElement>(`.wcp-file[data-path="${CSS.escape(before!.path)}"]`)!
  section.querySelector<HTMLInputElement>(`.wcp-file-head input.wcp-check`)!.click()
  return checkMovedOn(await watch(3000), before, next)
}

scenarios["in place: the agent editing above the top line in its file keeps that line on top"] = async () => {
  await reset(["A", "B"])
  await pickView("all")
  const before = await scrollToRow(changedRow, 0.3)
  const text = topText()
  await fetch("/rpc/testAgent", { method: "POST", body: JSON.stringify({ kind: "insert", path: before!.path }) })
  notifyChanged(folders.main)
  const samples = await watch(4000)
  const issues: string[] = []
  const shown = samples.filter((sample) => sample.spot?.line !== undefined)
  const moved = shown.filter((sample) => sample.spot!.path !== before!.path)
  if (moved.length) issues.push(`${moved.length} frames showed ${JSON.stringify(moved[0].spot)}`)
  if (topText() !== text) issues.push(`ended on "${topText()}", expected "${text}"`)
  if (Math.abs((spot()?.lineOffset ?? -99) - (before!.lineOffset ?? 0)) > 3)
    issues.push(`ended ${spot()?.lineOffset}px into the line, expected ${before!.lineOffset}`)
  return issues
}

// Each view keeps its own spot: leaving it for another view and coming back shows it where it was.
for (const [view, other] of [
  ["all-commits", "all"],
  ["all", "staged"],
  ["commit-2", "all-commits"],
] as const)
  scenarios[`in place: ${view} → ${other} → back keeps each view's spot`] = async () => {
    await reset(["A", "B"])
    await pickView(view)
    const before = { label: labelOf(view), spot: await scrollToRow(changedRow, 0.4) }
    await pickView(other)
    const elsewhere = await scrollDeep(0.15)
    await pickView(view)
    const issues = checkReturn(await watch(), before).map((issue) => `back to ${view}: ${issue}`)
    await pickView(other)
    if (!sameSpot(spot(), elsewhere))
      issues.push(`${other} showed ${JSON.stringify(spot())}, left at ${JSON.stringify(elsewhere)}`)
    return issues
  }

// ---------- Scroll writers that already work ----------

for (const delay of [400, 4500])
  scenarios[`reveal pins the file to the top while diffs take ${delay}ms`] = async () => {
    await reset(["A", "B"])
    await pickView("all")
    setDiffLatency(delay)
    const path = (await workingFiles()).at(-3)!
    setRevealTarget({ sessionID: sessions.A.id, path, seq: ++seq })
    const samples = await watch(delay + 2500)
    const first = samples.findIndex((sample) => sample.spot?.path === path)
    if (first === -1) return [`never showed ${path}: ended at ${JSON.stringify(samples.at(-1)?.spot)}`]
    const off = samples.slice(first).filter((sample) => sample.spot?.path !== path || sample.spot.offset > 3)
    return off.length ? [`${off.length} frames after reaching it showed ${JSON.stringify(off[0].spot)}`] : []
  }

scenarios["a minimap click scrolls there and holds still while diffs load"] = async () => {
  await reset(["A", "B"])
  await pickView("all-commits")
  setDiffLatency(400)
  const canvas = document.querySelector<HTMLCanvasElement>(".wcp-minimap")!
  const rect = canvas.getBoundingClientRect()
  const capture = Element.prototype.setPointerCapture
  Element.prototype.setPointerCapture = () => {}
  canvas.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1, clientY: rect.top + rect.height * 0.6 }),
  )
  canvas.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
  Element.prototype.setPointerCapture = capture
  const samples = await watch(2500)
  const root = scroller()!
  const issues: string[] = []
  const ratio = (root.scrollTop + root.clientHeight / 2) / root.scrollHeight
  if (Math.abs(ratio - 0.6) > 0.08) issues.push(`ended at ${Math.round(ratio * 100)}% of the list, clicked at 60%`)
  const first = samples.findIndex((sample) => sample.spot?.line !== undefined)
  if (first === -1) return [...issues, "never showed a line"]
  issues.push(...checkSteady(samples.slice(first), samples[first].spot, { loads: true }))
  return issues
}

scenarios["a moved-code pill scrolls its other end under the headers and holds it"] = async () => {
  await reset(["A", "B"])
  await pickView("all")
  setRevealTarget({ sessionID: sessions.A.id, path: "src/area-5/scoped.ts", seq: ++seq })
  await settle()
  await until(() => !!scroller()!.querySelector(".wcp-move-pill"))
  const pill = [...scroller()!.querySelectorAll<HTMLElement>(".wcp-move-pill")].find(
    (item) => item.getBoundingClientRect().top > viewTop() + 60,
  )
  if (!pill) return ["could not set up: no moved-code pill on screen"]
  pill.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }))
  pill.click()
  await until(() => !!scroller()!.querySelector(".wcp-flash"), 3000)
  const target = scroller()!.querySelector<HTMLElement>(".wcp-flash")!
  await settle()
  const issues: string[] = []
  const below = target.getBoundingClientRect().top - viewTop()
  // Near the end of the list the column can't scroll far enough to bring the line up that high.
  const root = scroller()!
  const atEnd = root.scrollTop >= root.scrollHeight - root.clientHeight - 1
  if (atEnd ? below < 60 : Math.abs(below - 66) > 6)
    issues.push(`the target line ended ${Math.round(below)}px below the top, expected 66`)
  const at = spot()
  issues.push(...checkSteady(await watch(800), at))
  return issues
}

scenarios["the files menu keeps the highlighted file in view and opens it"] = async () => {
  await reset(["A", "B"])
  await pickView("all")
  setSideWidth(600)
  await settle()
  document.querySelector<HTMLElement>("button.wcp-files-button")!.click()
  await until(() => !!document.querySelector(".wcp-files-search"))
  const search = document.querySelector<HTMLInputElement>(".wcp-files-search")!
  for (let i = 0; i < 16; i++) {
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }))
    await frame()
  }
  await frames(3)
  const list = document.querySelector<HTMLElement>(".wcp-files-list")!
  const row = list.querySelector<HTMLElement>("[data-highlight]")
  const issues: string[] = []
  if (!row) return ["no highlighted row"]
  const box = row.getBoundingClientRect()
  const view = list.getBoundingClientRect()
  if (box.top < view.top - 1 || box.bottom > view.bottom + 1) issues.push("the highlighted file is out of view")
  const path = row.title
  search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))
  await settle()
  if (spot()?.path !== path || spot()!.offset > 3) issues.push(`opened at ${JSON.stringify(spot())}, expected ${path}`)
  return issues
}

// ---------- PR tabs ----------

// Each session's PR tabs and Git changes draw only their own files and lines, in every painted frame, however tabs and
// sessions are switched: two PRs of one repo, PRs of two repos sharing a number, one PR read from two folders, and a
// push while its tab is open.
const SERVICE = { repo: "example/service", number: 4521 }
const SERVICE_77 = { repo: "example/service", number: 77 }
const OTHER = { repo: "example/other", number: 4521 }
const post = async <T,>(method: string, input: unknown = {}) =>
  (await (await fetch(`/rpc/${method}`, { method: "POST", body: JSON.stringify(input) })).json()) as T
const BRANCHES: Record<string, string> = {
  "example/service#4521": "pr-branch",
  "example/service#77": "feature-b",
  "example/other#4521": "feature",
}
/** Puts each PR's current head into the host's details store, as a read from GitHub does. */
const loadPrDetails = async () => {
  const { base, heads } = await post<{ base: string; heads: Record<string, string> }>("testPrs")
  setPrDetails(
    Object.fromEntries(
      Object.entries(heads).map(([key, head]) => {
        const [repo, number] = key.split("#") as [string, string]
        return [
          key,
          {
            ...pullRequest,
            repo,
            number: Number(number),
            branch: BRANCHES[key],
            url: `https://github.com/${repo}/pull/${number}`,
            id: `PR_${repo}_${number}`,
            headSha: head,
            baseSha: base,
          },
        ]
      }),
    ),
  )
}
/** What a tab may draw: its paths and, for a PR, the exact lines each file adds and removes. */
type Allowed = { name: string; files: Map<string, { adds: Set<string>; dels: Set<string> } | undefined> }
const prAllowed = async (pr: PrRef): Promise<Allowed> => {
  const { files } = await post<{ files: Record<string, { adds: string[]; dels: string[] }> }>("testPrExpected", pr)
  const trim = (lines: string[]) => new Set(lines.map((line) => line.trimEnd()))
  return {
    name: prRefKey(pr),
    files: new Map(
      Object.entries(files).map(([path, file]) => [path, { adds: trim(file.adds), dels: trim(file.dels) }]),
    ),
  }
}
const gitAllowed = async (session: SessionName): Promise<Allowed> => {
  const { paths } = await post<{ paths: string[] }>("testGitPaths", { directory: sessions[session].directory })
  return { name: `Git changes of ${session}`, files: new Map(paths.map((path) => [path, undefined])) }
}
const mergeAllowed = (a: Allowed, b: Allowed): Allowed => {
  const files = new Map(a.files)
  for (const [path, lines] of b.files) {
    const known = files.get(path)
    files.set(
      path,
      known && lines
        ? { adds: new Set([...known.adds, ...lines.adds]), dels: new Set([...known.dels, ...lines.dels]) }
        : (known ?? lines),
    )
  }
  return { name: a.name, files }
}

// A modified line drawn as one row interleaves its old and new text, so the new one is in it in order.
const BLEND_PREFIX = 8
const blendIndex = new WeakMap<Set<string>, Map<string, string[]>>()
const blendedOf = (adds: Set<string>, text: string) => {
  let index = blendIndex.get(adds)
  if (!index) {
    index = new Map()
    for (const line of adds) {
      const key = line.slice(0, BLEND_PREFIX)
      index.set(key, [...(index.get(key) ?? []), line])
    }
    blendIndex.set(adds, index)
  }
  const within = (line: string) => {
    let at = 0
    for (const char of text) if (at < line.length && char === line[at]) at++
    return at === line.length
  }
  return (index.get(text.slice(0, BLEND_PREFIX)) ?? []).some(within) || [...adds].some(within)
}
/** Everything drawn that `allowed` doesn't have: paths in the file list or diff, and added or removed lines. */
const strayContent = (allowed: Allowed) => {
  const pane = document.getElementById("review-panel")
  if (!pane) return { stray: [] as string[], lines: 0, paths: 0 }
  const stray: string[] = []
  const paths = new Set<string>()
  for (const item of pane.querySelectorAll<HTMLElement>("[data-path]")) {
    const path = item.dataset.path!
    paths.add(path)
    if (!allowed.files.has(path)) stray.push(`path ${path}`)
  }
  let lines = 0
  for (const section of pane.querySelectorAll<HTMLElement>(".wcp-file[data-path]")) {
    const expected = allowed.files.get(section.dataset.path!)
    if (!expected) continue
    for (const row of section.querySelectorAll<HTMLElement>(
      '[data-kind="add"], [data-kind="del"], [data-kind="blended"]',
    )) {
      const text = (row.querySelector(".wcp-code")?.textContent ?? "").trimEnd()
      lines++
      const known =
        row.dataset.kind === "blended"
          ? blendedOf(expected.adds, text)
          : (row.dataset.kind === "add" ? expected.adds : expected.dels).has(text)
      if (!known)
        stray.push(`${row.dataset.kind} line in ${section.dataset.path}: ${JSON.stringify(text.slice(0, 80))}`)
    }
  }
  return { stray, lines, paths: paths.size }
}
/** Checks every painted frame for `ms`, then that the tab ends up drawing something of its own. */
const watchContent = async (allowed: Allowed, ms = 2500) => {
  const issues: string[] = []
  const started = performance.now()
  let bad = 0
  let first: string | undefined
  let frameCount = 0
  while (performance.now() - started < ms) {
    await painted()
    frameCount++
    const { stray } = strayContent(allowed)
    if (!stray.length) continue
    bad++
    first ??= `${Math.round(performance.now() - started)}ms: ${stray.slice(0, 3).join("; ")}`
  }
  if (bad)
    issues.push(`${allowed.name}: drew another tab's content in ${bad} of ${frameCount} frames, first at ${first}`)
  await settle()
  const end = strayContent(allowed)
  if (end.stray.length)
    issues.push(`${allowed.name}: settled on another tab's content: ${end.stray.slice(0, 3).join("; ")}`)
  else if (
    // Git changes of a clean working copy may rightly show nothing; a PR always has lines to show.
    [...allowed.files.values()][0] !== undefined &&
    end.lines === 0
  )
    issues.push(`${allowed.name}: drew nothing of its own`)
  return issues
}

const KEY = (pr: PrRef) => prRefKey(pr).toLowerCase()
/** Shows `session` with its PR tab for `pr` read from `source` ("" for GitHub's diff), or its Git changes. */
const showTab = (session: SessionName, tab?: { pr: PrRef; source: string }) => {
  const id = sessions[session].id
  setPrTabs((all) => {
    const next = { ...all }
    if (tab) next[id] = { session: id, pr: tab.pr, source: tab.source }
    else delete next[id]
    return next
  })
  route(session)
}
const prTabsSetup = async () => {
  await reset(["A", "P"], "A")
  await loadPrDetails()
}

scenarios["pr tabs: two PRs and Git changes across two sessions"] = async () => {
  await prTabsSetup()
  const issues: string[] = []
  const steps: [string, SessionName, { pr: PrRef; source: string } | undefined][] = [
    ["A's Git changes", "A", undefined],
    ["A's #77 from another clone", "A", { pr: SERVICE_77, source: folders.main }],
    ["P's #4521", "P", { pr: SERVICE, source: folders.pr }],
    ["P's Git changes", "P", undefined],
    ["back to A's #77", "A", { pr: SERVICE_77, source: folders.main }],
    ["A's Git changes again", "A", undefined],
    ["P's Git changes again", "P", undefined],
  ]
  for (const [label, session, tab] of steps) {
    const allowed = tab ? await prAllowed(tab.pr) : await gitAllowed(session)
    showTab(session, tab)
    issues.push(...(await watchContent(allowed)).map((issue) => `${label}: ${issue}`))
  }
  return issues
}

scenarios["pr tabs: one number in two repos"] = async () => {
  await prTabsSetup()
  const issues: string[] = []
  const steps: [string, SessionName, { pr: PrRef; source: string }][] = [
    ["A's example/service#4521", "A", { pr: SERVICE, source: folders.pr }],
    ["A's example/other#4521 from GitHub", "A", { pr: OTHER, source: "" }],
    ["A's example/service#4521 again", "A", { pr: SERVICE, source: folders.pr }],
    ["P's example/other#4521 from GitHub", "P", { pr: OTHER, source: "" }],
    ["back to A's example/service#4521", "A", { pr: SERVICE, source: folders.pr }],
    ["back to P's example/other#4521", "P", { pr: OTHER, source: "" }],
  ]
  for (const [label, session, tab] of steps) {
    const allowed = await prAllowed(tab.pr)
    showTab(session, tab)
    issues.push(...(await watchContent(allowed)).map((issue) => `${label}: ${issue}`))
  }
  return issues
}

scenarios["pr tabs: one PR in two sessions from different folders"] = async () => {
  await prTabsSetup()
  const allowed = await prAllowed(SERVICE_77)
  const issues: string[] = []
  // A reads #77 from a clone on another branch; P from the worktree checked out on #77's branch.
  showTab("A", { pr: SERVICE_77, source: folders.main })
  issues.push(...(await watchContent(allowed)).map((issue) => `A: ${issue}`))
  const before = { label: modeLabel(), spot: await scrollDeep(0.6), display: display() }
  showTab("P", { pr: SERVICE_77, source: folders.other })
  issues.push(...(await watchContent(allowed)).map((issue) => `P: ${issue}`))
  const pSpot = await scrollDeep(0.2)
  if (sameSpot(pSpot, before.spot)) issues.push("could not set up: P scrolled to A's spot")
  route("A")
  const [samples, content] = await Promise.all([watch(2500), watchContent(allowed)])
  issues.push(...checkReturn(samples, before).map((issue) => `back to A: ${issue}`))
  issues.push(...content.map((issue) => `back to A: ${issue}`))
  route("P")
  await settle()
  if (!sameSpot(spot(), pSpot))
    issues.push(`back to P: ended at ${JSON.stringify(spot())}, expected ${JSON.stringify(pSpot)}`)
  return issues
}

scenarios["pr tabs: a push while the tab is open"] = async () => {
  await prTabsSetup()
  const issues: string[] = []
  const tab = { pr: SERVICE, source: folders.pr }
  const before = await prAllowed(SERVICE)
  showTab("P", tab)
  issues.push(...(await watchContent(before)).map((issue) => `before the push: ${issue}`))
  const place = await scrollDeep(0.5)
  const { head } = await post<{ head: string }>("testPush", { key: KEY(SERVICE) })
  const after = await prAllowed(SERVICE)
  // The tab may show the commits it had until the new ones load, but nothing that's in neither.
  const either = mergeAllowed(after, before)
  setPrDetails((all) => ({ ...all, [KEY(SERVICE)]: { ...all[KEY(SERVICE)], headSha: head } }))
  issues.push(...(await watchContent(either, 4000)).map((issue) => `after the push: ${issue}`))
  if (!sameSpot(spot(), place))
    issues.push(`after the push: moved to ${JSON.stringify(spot())} from ${JSON.stringify(place)}`)
  // The new file sorts first, above the place kept, and lists only once it's scrolled to.
  await scrollDeep(0, 0)
  if (!document.querySelector('#review-panel .wcp-file[data-path="apps/service-api/src/pushed.ts"]'))
    issues.push("after the push: the pushed file isn't shown")
  return issues
}

// ---------- Loading data ----------

// What the panel reads in the background reaches the screen whatever it was doing when the data changed: hidden,
// unmounted, mid-load, failing once, or with your own change still on its way to GitHub.
const within = async (check: () => boolean, ms: number) => {
  const started = performance.now()
  while (performance.now() - started < ms) {
    if (check()) return true
    await frame()
  }
  return check()
}
const fileHead = (path: string) =>
  document.querySelector<HTMLElement>(`.wcp-diff .wcp-file[data-path="${CSS.escape(path)}"] .wcp-file-head`)
const viewedOnScreen = (path: string) => !!fileHead(path)?.classList.contains("wcp-file-viewed")
const firstUnviewed = () =>
  [...document.querySelectorAll<HTMLElement>(".wcp-diff .wcp-file[data-path]")].find(
    (section) => !section.querySelector(".wcp-file-head")?.classList.contains("wcp-file-viewed"),
  )?.dataset.path
/**
 * Scrolls down until a file that isn't viewed is drawn and returns it. Viewed files start collapsed only the first time
 * a session shows a PR head, so an earlier scenario may have left them expanded and the first one far down.
 */
const scrollToUnviewed = async () => {
  for (let step = 0; step < 40; step++) {
    const path = firstUnviewed()
    if (path) {
      fileHead(path)!.scrollIntoView({ block: "start" })
      await settle()
      return path
    }
    const root = scroller()!
    root.dispatchEvent(new WheelEvent("wheel", { bubbles: true }))
    root.scrollTop += root.clientHeight
    await settle(150)
  }
  return undefined
}
const clickRefresh = async () => {
  document.querySelector<HTMLElement>('.wcp-more button[aria-label="changes.more"]')!.click()
  await until(() => !!document.querySelector(".wcp-more-menu"))
  document.querySelector<HTMLElement>('.wcp-more-row:has([data-icon="outline-rotate-clockwise"])')!.click()
}
const serverViewed = async () => new Set((await post<{ viewed: string[] }>("testViewed")).viewed)

scenarios["data: a viewed mark made during a refresh survives it"] = async () => {
  await prSetup()
  const path = await scrollToUnviewed()
  if (!path) return ["could not set up: no file is unviewed"]
  methodLatency.set("githubSetViewed", 1500)
  fileHead(path)!.querySelector<HTMLElement>(".wcp-viewed .wcp-check")!.click()
  await frames(2)
  await clickRefresh()
  await wait(2500)
  await settle()
  const issues: string[] = []
  if (!viewedOnScreen(path)) issues.push(`${path} lost its viewed mark after the refresh`)
  if (!(await serverViewed()).has(path)) issues.push(`${path} wasn't marked viewed on GitHub`)
  await clickRefresh()
  await settle()
  if (!viewedOnScreen(path)) issues.push(`${path} lost its viewed mark after a second refresh`)
  return issues
}

scenarios["data: viewed marks come back on refresh after a failed read"] = async () => {
  await prSetup()
  const path = await scrollToUnviewed()
  if (!path) return ["could not set up: no file is unviewed"]
  route("R")
  await settle()
  await post("githubSetViewed", { path, viewed: true })
  aheadBy(31_000)
  failNext.set("githubViewedFiles", Infinity)
  route("P")
  await wait(1500)
  await settle()
  if (viewedOnScreen(path)) return ["could not set up: the new mark showed although GitHub's answer failed"]
  failNext.delete("githubViewedFiles")
  await clickRefresh()
  return (await within(() => viewedOnScreen(path), 4000)) ? [] : [`${path} didn't show as viewed after Refresh`]
}

/** Hides the pane, lets the agent add a file, and says whether the list counts it within `ms` of showing it again. */
const hiddenAgentFile = async (notify: boolean, ms: number) => {
  await reset()
  await pickView("all")
  const before = fileCount()
  if (before === undefined) return ["could not set up: no file count"]
  setPaneShown(false)
  await frames(5)
  await post("testAgent", { kind: "new" })
  if (notify) notifyChanged(folders.main)
  await wait(1000)
  setPaneShown(true)
  return (await within(() => fileCount() === before + 1, ms))
    ? []
    : [`the list counted ${fileCount()} files ${ms}ms after showing, expected ${before + 1}`]
}
scenarios["data: changes reported while the pane is hidden show when it's back"] = () => hiddenAgentFile(true, 3000)
scenarios["data: edits made while the pane is hidden show soon after it's back"] = () => hiddenAgentFile(false, 7000)

scenarios["data: marks made on GitHub while away show when a hidden panel is shown"] = async () => {
  await prSetup()
  const path = await scrollToUnviewed()
  if (!path) return ["could not set up: no file is unviewed"]
  route("R")
  await settle()
  await post("githubSetViewed", { path, viewed: true })
  aheadBy(31_000)
  setPaneShown(false)
  route("P")
  await wait(1000)
  setPaneShown(true)
  return (await within(() => viewedOnScreen(path), 4000)) ? [] : [`${path} didn't show as viewed within 4s`]
}

scenarios["data: viewed marks still arrive when the panel is left and reopened mid-load"] = async () => {
  await prSetup()
  const path = await scrollToUnviewed()
  if (!path) return ["could not set up: no file is unviewed"]
  route("R")
  await settle()
  await post("githubSetViewed", { path, viewed: true })
  aheadBy(31_000)
  methodLatency.set("githubViewedFiles", 1500)
  route("P")
  await wait(300)
  route("R")
  await wait(100)
  route("P")
  return (await within(() => viewedOnScreen(path), 5000)) ? [] : [`${path} didn't show as viewed within 5s`]
}

scenarios["data: a push while the PR tab is away shows on return"] = async () => {
  await prTabsSetup()
  const issues: string[] = []
  const tab = { pr: SERVICE, source: folders.pr }
  const before = await prAllowed(SERVICE)
  showTab("P", tab)
  issues.push(...(await watchContent(before)).map((issue) => `before the push: ${issue}`))
  showTab("A")
  await settle()
  const { head } = await post<{ head: string }>("testPush", { key: KEY(SERVICE) })
  setPrDetails((all) => ({ ...all, [KEY(SERVICE)]: { ...all[KEY(SERVICE)], headSha: head } }))
  const after = await prAllowed(SERVICE)
  route("P")
  issues.push(...(await watchContent(mergeAllowed(after, before), 4000)).map((issue) => `after the push: ${issue}`))
  await scrollDeep(0, 0)
  if (!document.querySelector('#review-panel .wcp-file[data-path="apps/service-api/src/pushed.ts"]'))
    issues.push("after the push: the pushed file isn't shown")
  return issues
}

const suite = {
  names: () => Object.keys(scenarios),
  calls,
  timeouts,
  result: undefined as Result[] | undefined,
  running: false,
  /** Runs every scenario, or those whose names include `filter`; results land in `suite.result`. */
  async run(filter = "") {
    suite.running = true
    const results: Result[] = []
    suite.result = results
    for (const [name, scenario] of Object.entries(scenarios)) {
      if (!name.includes(filter)) continue
      const started = performance.now()
      let issues: string[]
      try {
        issues = await scenario()
      } catch (cause) {
        issues = [`threw: ${cause instanceof Error ? cause.message : String(cause)}`]
      }
      results.push({ name, pass: issues.length === 0, issues, ms: Math.round(performance.now() - started) })
    }
    suite.running = false
    return results
  },
  summary() {
    const results = suite.result ?? []
    return {
      running: suite.running,
      passed: results.filter((result) => result.pass).length,
      failed: results.filter((result) => !result.pass).map((result) => ({ name: result.name, issues: result.issues })),
    }
  },
}
Object.assign(window, {
  suite,
  spot,
  route,
  settle,
  display,
  debug: {
    reset,
    pickView,
    scrollDeep,
    spots,
    setWrap,
    setSideWidth,
    scroller,
    frames,
    expandedBy,
    painted,
    showTab,
    prTabsSetup,
    prAllowed,
    strayContent,
    folders,
    calls,
    setPrDetails,
  },
})
