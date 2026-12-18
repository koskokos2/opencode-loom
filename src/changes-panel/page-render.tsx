import { createSignal, Show } from "solid-js"
import { render } from "solid-js/web"
import type { Context } from "@opencode/plugin/gui"
import { createChangesPanel } from "../changes-panel"
import { changesCache, commitsCache, remoteCache } from "./caches"
import { prOfChangesTab } from "./pr-ref"
import type { ChangesPanelDeps } from "./deps"
import { controls, theme, translate } from "./page-controls"
import type { PageSession } from "./page-channel"
import type { pageReads } from "./page-reads"
import { isTurn, type PagePrefs, type PageState } from "./page-state"
import "../changes.css"

export function mount(session: PageSession, reads: ReturnType<typeof pageReads>, initial: PageState) {
  const { sessionId: id, send } = session
  const pr = prOfChangesTab(session.tab)
  const comparison = pr ? initial.comparison : undefined
  const directory = comparison?.directory ?? session.directory
  remoteCache.clear()
  theme(initial.theme)
  // Reacquire the native path and commit lists before requesting any file.
  changesCache.delete(directory)
  commitsCache.clear()
  const [visible, setVisible] = createSignal(true)
  const [working, setWorking] = createSignal(initial.working ? 1 : 0)
  const [prefs, setPrefs] = createSignal(initial.prefs)
  const [feedback, setFeedback] = createSignal("")
  let timer: number | undefined
  function show({ title }: { title: string }) {
    setFeedback(title)
    window.clearTimeout(timer)
    timer = window.setTimeout(() => setFeedback(""), 1800)
  }
  const pending = new Map<string, number>()
  function save(field: string, value: unknown, delayKey?: string) {
    if (!delayKey) return send({ kind: "settings", field, value })
    window.clearTimeout(pending.get(delayKey))
    pending.set(
      delayKey,
      window.setTimeout(() => {
        pending.delete(delayKey)
        send({ kind: "settings", field, value })
      }, 100),
    )
  }
  function set<K extends keyof PagePrefs>(field: K, value: PagePrefs[K]) {
    setPrefs((prev) => ({ ...prev, [field]: value }))
    save(field, value, field === "width" ? field : undefined)
  }
  const host = {
    id: "opencode-worktree-sidebar",
    ui: controls,
    t: translate,
    plural: (key: string, n: number) => translate(`${key}.${n === 1 ? "one" : "other"}`, { count: n }),
    sessions: { current: () => ({ id, directory }) },
    screen: { current: () => undefined },
    layout: { state: () => (visible() ? "visible" : "listed") },
    desktop: { os: initial.platform },
    appearance: { font: () => "var(--loom-mono)" },
    toast: { show },
    system: {
      copy: async (text: string) => {
        if (text.length > 1024 * 1024 || !send({ kind: "copy", text })) {
          show({ title: "Could not copy the selection." })
          throw new Error("Copy unavailable")
        }
      },
    },
  }
  let onChange: ((event: { data: { directory: string } }) => void) | undefined
  let turnChanged: (() => void) | undefined
  const rpc = {
    gitChanges: (input: unknown) => reads.request("gitChanges", input),
    githubPrFiles: (input: unknown) => reads.request("githubPrFiles", input),
    gitFetchPr: async () => ({ ok: !!comparison, head: comparison?.headSha }),
    gitCommits: (input: unknown) => reads.request("gitCommits", input),
    gitRangeFiles: (input: unknown) => reads.request("gitRangeFiles", input),
    gitFileDiff: (input: unknown) => reads.request("gitFileDiff", input),
    gitFileImage: (input: unknown) => reads.request("gitFileImage", input),
    events: {
      on: (_event: string, fn: typeof onChange) => {
        onChange = fn
        return () => {
          onChange = undefined
        }
      },
    },
  }
  const spots = new Map(initial.spots.map((spot) => [spot.view, spot]))
  let view = initial.view
  const unavailable = (): never => {
    throw new Error("This action is unavailable in the read-only Changes view.")
  }
  // The shared renderer uses a subset of the 2.5 host. Keep unsupported
  // actions out of the page's RPC object, even if a control regresses.
  const deps: ChangesPanelDeps = {
    inspectOnly: true,
    lastTurn: pr
      ? undefined
      : {
          async load() {
            const value = await reads.request("lastTurn", { directory })
            if (!isTurn(value)) throw Error("Missing session diff")
            return value
          },
          watch(_, changed) {
            turnChanged = changed
            return () => {
              turnChanged = undefined
            }
          },
        },
    workingTarget: () => (working() ? { sessionID: id, mode: "unstaged", seq: working() } : undefined),
    prDetails: pr
      ? {
          get: () => ({
            ...pr,
            branch: initial.branch || pr.repo,
            base: comparison?.base ?? "",
            baseSha: comparison?.baseSha,
            headSha: comparison?.headSha,
            title: "",
            url: `https://github.com/${pr.repo}/pull/${pr.number}`,
            state: "open",
          }),
          refresh: () => {},
        }
      : undefined,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- only the reads permitted for this binding and the change listener
    rpc: () => rpc as unknown as ReturnType<ChangesPanelDeps["rpc"]>,
    PolishField: unavailable,
    retryPush: unavailable,
    reviewChanges: unavailable,
    fixFailure: unavailable,
    prompt: unavailable,
    commitInstructions: unavailable,
    hasOverlap: () => false,
    snapshot: () => undefined,
    switchBranch: () => send({ kind: "switch" }),
    changed: () => send({ kind: "refresh" }),
    icons: {
      commit: "outline-list-changelog",
      contextLess: "minus",
      contextMore: "plus",
      contextAll: "bullet-list",
      filter: "sliders",
      split: "split",
      pr: "branch",
    },
    prefs: {
      layout: () => prefs().layout,
      setLayout: (value) => set("layout", value),
      wrap: () => prefs().wrap,
      setWrap: (value) => set("wrap", value),
      ignoreWhitespace: () => prefs().ignoreWhitespace,
      setIgnoreWhitespace: (value) => set("ignoreWhitespace", value),
      contextLines: () => prefs().lines,
      setContextLines: (value) => set("lines", value),
      imageMode: () => prefs().image,
      setImageMode: (value) => set("image", value),
      commitOpen: () => false,
      setCommitOpen: unavailable,
    },
    fileList: {
      shown: () => prefs().files,
      set: (value) => set("files", value),
      width: () => prefs().width,
      setWidth: (value) => set("width", value),
    },
    view: {
      get: () => view,
      set: (_, next) => {
        view = next
        save("view", next)
      },
    },
    scrollSpots: {
      get: (_, name) => spots.get(name),
      set: (_, name, spot) => {
        const value = { ...spot, view: name }
        spots.set(name, value)
        save("scroll", value, name)
      },
    },
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- this local adapter implements only the host services used by read-only Changes
  const panel = createChangesPanel(host as unknown as Context, deps)
  const dispose = render(
    () => (
      <>
        <panel.View sessionID={id} directory={directory} pr={pr} remote={!!pr && !comparison} />
        <Show when={feedback()}>
          <div role="status" class="loom-feedback">
            {feedback()}
          </div>
        </Show>
      </>
    ),
    document.body,
  )
  return {
    working: () => setWorking((seq) => seq + 1),
    turn: () => turnChanged?.(),
    refresh: () => onChange?.({ data: { directory } }),
    visibility(active: boolean) {
      setVisible(active)
      if (active) turnChanged?.()
      if (active) onChange?.({ data: { directory } })
    },
    dispose() {
      dispose()
      window.clearTimeout(timer)
      for (const job of pending.values()) window.clearTimeout(job)
    },
  }
}
